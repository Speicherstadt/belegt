import { describe, expect, it } from "vitest";
import { countLabel } from "./count.ts";

describe("anzahl", () => {
  it("nimmt bei genau 1 die Einzahl, sonst die Mehrzahl", () => {
    expect(countLabel(1, "Dokument", "Dokumente")).toBe("1 Dokument");
    expect([0, 2, 11].map((n) => countLabel(n, "Seite", "Seiten"))).toEqual(["0 Seiten", "2 Seiten", "11 Seiten"]);
  });
});
