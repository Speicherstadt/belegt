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

  it("zählt, zum wievielten Mal derselbe Schlüssel innerhalb der Dauer gemerkt wird", () => {
    let jetzt = 0;
    const merker = fehlerMerker({ dauerMs: 100, jetzt: () => jetzt });
    expect(merker.merken("a", "timeout")).toBe(1);
    expect(merker.merken("a", "memory")).toBe(2);
    expect(merker.merken("b", "timeout")).toBe(1);
    expect(merker.merken("a", "busy")).toBe(0);
    jetzt = 201;
    expect(merker.merken("a", "timeout")).toBe(1);
  });
});

describe("Merker in der Vorschau", () => {
  it("hält einen Fehler ohne eigene Dauer zehn Minuten fest, danach nicht mehr", () => {
    let jetzt = 0;
    const merker = fehlerMerker({ jetzt: () => jetzt });
    merker.merken("seite", "timeout");
    jetzt = 10 * 60_000 - 1;
    expect(merker.bekannt(["seite"])).toBe("timeout");
    jetzt = 10 * 60_000 + 1;
    expect(merker.bekannt(["seite"])).toBeNull();
  });
});
