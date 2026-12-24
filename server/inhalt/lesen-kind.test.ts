import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isRunning } from "../test-process.ts";
import { lesenImKind } from "./inhalt.ts";

/** Mit einem Programm namens tesseract, das sich verhält, wie der Test es braucht */
describe("Lesen mit Texterkennung im eigenen Prozess", { timeout: 30_000 }, () => {
  let folder: string;
  const fakeTesseract = async (script: string) => {
    const program = join(folder, "tesseract");
    await writeFile(program, `#!/bin/sh\n${script}\n`);
    await chmod(program, 0o755);
  };
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "belegt-lesen-"));
    vi.stubEnv("PATH", `${folder}${delimiter}${process.env.PATH}`);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  });
  const read = (timeout?: number) => lesenImKind(new Uint8Array([1]), "image/png", { ocr: true, zeitlimit: timeout });

  it("nennt, woran Tesseract scheiterte, aber nicht dessen Ausgabe", async () => {
    await fakeTesseract("echo 'Kontonummer 4711' >&2; exit 5");
    await expect(read()).rejects.toThrow(/^tesseract: beendet mit Code 5$/);
    await fakeTesseract("kill -9 $$");
    await expect(read()).rejects.toThrow(/^tesseract: abgebrochen \(SIGKILL\)$/);
  });

  it("beendet Tesseract mit dem Kind, wenn das Zeitlimit abläuft", async () => {
    const pidFile = join(folder, "pid");
    await fakeTesseract(`echo $$ > '${pidFile}'\nexec sleep 20`);
    await expect(read(3_000)).rejects.toThrow("bun: abgebrochen (Zeitlimit)");
    const pid = Number(await readFile(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(isRunning(pid), "Tesseract läuft noch").toBe(false), { timeout: 2_000 });
  });
});
