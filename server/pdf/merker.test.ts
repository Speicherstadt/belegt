import { describe, expect, it } from "vitest";
import { fehlerMerker } from "./merker.ts";

describe("Merker für gescheiterte Aufträge", () => {
  it("merkt sich, woran ein Auftrag scheiterte, bis die Dauer um ist", () => {
    let jetzt = 1000;
    const merker = fehlerMerker({ dauerMs: 100, jetzt: () => jetzt });
    expect(merker.bekannt(["a"])).toBeNull();
    merker.merken("a", "timeout");
    expect(merker.bekannt(["b", "a"])).toBe("timeout");
    jetzt = 1100;
    expect(merker.bekannt(["a"])).toBe("timeout");
    jetzt = 1101;
    expect(merker.bekannt(["a"])).toBeNull();
  });

  it("merkt sich nur, was am Dokument liegt: nicht busy, closed oder eine fehlende Seite", () => {
    const merker = fehlerMerker();
    for (const code of ["busy", "closed", "page"] as const) merker.merken("a", code);
    expect(merker.bekannt(["a"])).toBeNull();
    for (const code of ["unreadable", "password", "too-large", "timeout", "memory", "crashed"] as const) {
      merker.merken(code, code);
      expect(merker.bekannt([code])).toBe(code);
    }
  });

  it("wächst nicht ohne Grenze: Über max fällt der älteste Eintrag weg", () => {
    const merker = fehlerMerker({ max: 2 });
    merker.merken("a", "timeout");
    merker.merken("b", "timeout");
    merker.merken("c", "timeout");
    expect(merker.bekannt(["a"])).toBeNull();
    expect(merker.bekannt(["b"])).toBe("timeout");
    expect(merker.bekannt(["c"])).toBe("timeout");
  });
});
