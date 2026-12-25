import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Compose gibt nur weiter, was in compose.yml steht: Eine Einstellung aus der Doku, die dort fehlt, wirkt in .env nicht,
 * und niemand meldet es. Darum steht jede Variable aus docs/entwicklung.md („Einstellungen“) in beiden Dateien.
 */
const read = (file: string) => readFileSync(join(import.meta.dirname, "..", file), "utf8");

/** Fest im Image (Containerfile): Pfade im Volume und Ports im Container */
const FIXED = ["PORT", "DOCUMENTS_DIR", "IMPORT_ORDNER", "SMTP_PORT"];

const documented = (read("docs/entwicklung.md").split("## Einstellungen")[1]?.split("\n## ")[0] ?? "")
  .split("\n")
  .filter((line) => line.startsWith("| `"))
  .flatMap((line) => [...line.split("|")[1]!.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]!));

describe("Einstellungen in Compose", () => {
  it("liest die Tabelle der Doku", () => {
    expect(documented).toContain("ARCHIVFASSUNG");
    expect(documented.length).toBeGreaterThan(40);
  });

  it.each(["deploy/compose.yml", "compose.yml"])("%s gibt jede Einstellung aus der Doku weiter", (file) => {
    const passed = new Set([...read(file).matchAll(/^ +([A-Z][A-Z0-9_]+): \$\{/gm)].map((m) => m[1]!));
    expect(documented.filter((name) => !FIXED.includes(name) && !passed.has(name))).toEqual([]);
  });
});
