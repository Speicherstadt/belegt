import { describe, expect, it } from "vitest";
import { createErrorCache } from "./error-cache.ts";

describe("Merker für gescheiterte Aufträge", () => {
  it("merkt sich, woran ein Auftrag scheiterte, bis die Dauer um ist", () => {
    let now = 1000;
    const cache = createErrorCache({ ttlMs: 100, now: () => now });
    expect(cache.find(["a"])).toBeNull();
    cache.record("a", "timeout");
    expect(cache.find(["b", "a"])).toBe("timeout");
    now = 1100;
    expect(cache.find(["a"])).toBe("timeout");
    now = 1101;
    expect(cache.find(["a"])).toBeNull();
  });

  it("merkt sich nur, was am Dokument liegt: nicht busy, closed oder eine fehlende Seite", () => {
    const cache = createErrorCache();
    for (const code of ["busy", "closed", "page"] as const) cache.record("a", code);
    expect(cache.find(["a"])).toBeNull();
    for (const code of ["unreadable", "password", "too-large", "timeout", "memory", "crashed"] as const) {
      cache.record(code, code);
      expect(cache.find([code])).toBe(code);
    }
  });

  it("wächst nicht ohne Grenze: Über max fällt der älteste Eintrag weg", () => {
    const cache = createErrorCache({ max: 2 });
    cache.record("a", "timeout");
    cache.record("b", "timeout");
    cache.record("c", "timeout");
    expect(cache.find(["a"])).toBeNull();
    expect(cache.find(["b"])).toBe("timeout");
    expect(cache.find(["c"])).toBe("timeout");
  });

  it("zählt, zum wievielten Mal derselbe Schlüssel innerhalb der Dauer gemerkt wird", () => {
    let now = 0;
    const cache = createErrorCache({ ttlMs: 100, now: () => now });
    expect(cache.record("a", "timeout")).toBe(1);
    expect(cache.record("a", "memory")).toBe(2);
    expect(cache.record("b", "timeout")).toBe(1);
    expect(cache.record("a", "busy")).toBe(0);
    now = 201;
    expect(cache.record("a", "timeout")).toBe(1);
  });
});

describe("Merker in der Vorschau", () => {
  it("hält einen Fehler ohne eigene Dauer zehn Minuten fest, danach nicht mehr", () => {
    let now = 0;
    const cache = createErrorCache({ now: () => now });
    cache.record("seite", "timeout");
    now = 10 * 60_000 - 1;
    expect(cache.find(["seite"])).toBe("timeout");
    now = 10 * 60_000 + 1;
    expect(cache.find(["seite"])).toBeNull();
  });
});
