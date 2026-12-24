import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Ein Bun-Prozess mit einem Geheimnis startet ein Kind ohne Umgebung, das bei ihm nachsieht */
function childReadsParent(before: string): string {
  const read = `grep -qa GEHEIM=probe "/proc/$PPID/environ" && echo gelesen || echo gesperrt`;
  const code = `${before}
    const child = Bun.spawnSync(["/bin/sh", "-c", ${JSON.stringify(read)}], { env: { PATH: "/usr/bin:/bin" } });
    process.stdout.write(child.stdout.toString().trim());`;
  const r = spawnSync("bun", ["-e", code], {
    env: { PATH: process.env.PATH, GEHEIM: "probe" },
    encoding: "utf8",
  });
  expect(r.stderr.includes("nicht vor Kindprozessen geschützt")).toBe(false);
  return r.stdout;
}

// root liest unter Linux immer mit; im Image und in der CI laufen die Prozesse ohne root
describe.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("Umgebung der App", () => {
  it("Angriff: ein Kind liest die Umgebung der App über /proc", () => {
    expect(childReadsParent("")).toBe("gelesen");
    const module = JSON.stringify(join(import.meta.dirname, "process-memory.ts"));
    expect(childReadsParent(`(await import(${module})).protectProcessMemory();`)).toBe("gesperrt");
  });
});

describe("Prozesse mit Geheimnissen", () => {
  it.each(["index.ts", "worker.ts", "smtp.ts"])("%s schützt sich, bevor es die Umgebung liest", (file) => {
    const source = readFileSync(join(import.meta.dirname, file), "utf8");
    expect(source).toMatch(/^protectProcessMemory\(\);\nconst env = readEnv\(\);$/m);
  });

  it("der Healthcheck im Image startet ohne Shell, die die Umgebung lesbar trüge", () => {
    const image = readFileSync(join(import.meta.dirname, "../Containerfile"), "utf8");
    expect(image).toMatch(/^HEALTHCHECK .* CMD \["bun", /m);
  });
});
