import { expect, it } from "vitest";
import { voruebergehend } from "./leser.ts";

it("hält einen vollen Datenträger für vorübergehend, auch als Meldung aus einem Kindprozess, einen Fehler der Datei nicht", () => {
  const full = "ENOSPC: no space left on device, write";
  expect(voruebergehend(Object.assign(new Error(full), { code: "ENOSPC" }))).toBe(true);
  expect(voruebergehend(new Error(full))).toBe(true);
  expect(voruebergehend(new Error("Archivfassung zu groß"))).toBe(false);
});
