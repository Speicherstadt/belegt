import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ausfuehren } from "./inhalt/ocr.ts";

const MIB = 1024 * 1024;

/** Belegt 40 × 16 MiB und bleibt dann stehen; jede Seite ist beschrieben, sonst zählte sie nicht */
const HUNGRY = `
  const blocks = [];
  for (let i = 0; i < 40; i++) { blocks.push(new Uint8Array(16 * 1024 * 1024).fill(i + 1)); await Bun.sleep(20); }
  await Bun.sleep(60_000);`;

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    // Ein beendetes Kind ohne Elternprozess, der es abholt, steht noch als Zombie da
    return !existsSync("/proc") || existsSync(`/proc/${pid}/cwd`);
  } catch {
    return false;
  }
};

describe("Kindprozesse für fremde Dateien", { timeout: 30_000 }, () => {
  let folder: string;
  const script = async (name: string, code: string) => {
    const path = join(folder, name);
    await writeFile(path, code);
    return path;
  };
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "belegt-child-"));
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  });

  it("Angriff: Kind liest DATABASE_URL", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://geheim");
    vi.stubEnv("BELEGT_SCHLUESSEL", "geheim");
    vi.stubEnv("OCR_SPRACHEN", "deu");
    const child = await script("env.ts", "process.stdout.write(JSON.stringify(process.env))");
    const env = JSON.parse(await ausfuehren("bun", [child])) as Record<string, string>;
    // Verglichen werden nur Namen: Eine rote Meldung soll keine Umgebung ins Log schreiben
    expect(env.PATH === process.env.PATH).toBe(true);
    expect(env.OCR_SPRACHEN).toBe("deu");
    // PWD und Ähnliches setzt die Shell selbst
    const allowed = ["PATH", "OCR_SPRACHEN", "TESSDATA_PREFIX", "OMP_THREAD_LIMIT", "PWD", "OLDPWD", "SHLVL", "_"];
    expect(Object.keys(env).filter((name) => !allowed.includes(name))).toEqual([]);
  });

  it("Angriff: Kind lädt die .env aus dem Ordner der App", async () => {
    const child = await script("dotenv.ts", "process.stdout.write(process.env.GEHEIM_AUS_DATEI ?? process.cwd())");
    await writeFile(join(folder, ".env"), "GEHEIM_AUS_DATEI=geheim\n");
    // Vitest erlaubt kein chdir in seinen Threads: Ein Prozess im Ordner mit der .env ruft ausfuehren auf
    const parent = await script(
      "parent.ts",
      `import { ausfuehren } from ${JSON.stringify(join(import.meta.dirname, "inhalt/ocr.ts"))};
       process.chdir(${JSON.stringify(folder)});
       process.stdout.write(await ausfuehren("bun", [${JSON.stringify(child)}]));`,
    );
    expect(await ausfuehren("bun", [parent])).toBe("/");
  });

  it("beendet ein Kind über der Speichergrenze, danach läuft das nächste", async () => {
    const child = await script("hungry.ts", HUNGRY);
    const start = Date.now();
    await expect(ausfuehren("bun", [child], undefined, 20_000, { speichergrenze: 256 * MIB })).rejects.toThrow(
      "bun: abgebrochen (zu viel Speicher)",
    );
    expect(Date.now() - start).toBeLessThan(10_000);
    expect(await ausfuehren("echo", ["weiter"])).toBe("weiter\n");
  });

  it("beendet mit gruppe auch, was das Kind selbst gestartet hat", async () => {
    const pidFile = join(folder, "enkel");
    const child = await script(
      "family.ts",
      `const p = Bun.spawn(["sleep", "60"]); await Bun.write(${JSON.stringify(pidFile)}, String(p.pid)); ${HUNGRY}`,
    );
    await expect(
      ausfuehren("bun", [child], undefined, 20_000, { gruppe: true, speichergrenze: 256 * MIB }),
    ).rejects.toThrow("zu viel Speicher");
    const grandchild = Number(await readFile(pidFile, "utf8"));
    await vi.waitFor(() => expect(isRunning(grandchild)).toBe(false), 5_000);
  });

  it("übernimmt stderr nicht in die Meldung: Es kann die Datei zitieren", async () => {
    const child = await script("stderr.ts", 'console.error("Kontonummer 4711"); process.exit(3)');
    await expect(ausfuehren("bun", [child])).rejects.toThrow(/^bun: beendet mit Code 3$/);
  });

  it("schreibt keinen Speicherabzug und gibt Argumente unverändert weiter", async () => {
    expect((await ausfuehren("sh", ["-c", "ulimit -c"])).trim()).toBe("0");
    expect(await ausfuehren("printf", ["%s|", "$(id)", "a b", "'\""])).toBe("$(id)|a b|'\"|");
  });
});
