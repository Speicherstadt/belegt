import { describe, expect, it, vi } from "vitest";
import { ausEingang, nachbarn } from "./blaettern.ts";

const liste = { ids: ["a", "b", "c"], zurueck: "/eingang" };

describe("nachbarn", () => {
  it("kennt Vorgänger, Nachfolger und Stelle", () => {
    expect(nachbarn(liste, "b")).toEqual({ vorher: "a", weiter: "c", stelle: 2, anzahl: 3 });
  });
  it("hat am Rand nur eine Richtung", () => {
    expect(nachbarn(liste, "a")).toMatchObject({ vorher: null, weiter: "b" });
    expect(nachbarn(liste, "c")).toMatchObject({ vorher: "b", weiter: null });
  });
  it("ohne Liste oder fremde ID gibt es nichts zu blättern", () => {
    expect(nachbarn(null, "a")).toEqual({ vorher: null, weiter: null, stelle: 0, anzahl: 0 });
    expect(nachbarn(liste, "x").anzahl).toBe(0);
  });
});

describe("ausEingang", () => {
  const eingang = `${import.meta.env.BASE_URL}eingang`;
  it("gilt im Schnellmodus, auch ohne Liste", () => {
    expect(ausEingang(null, "a", true)).toBe(true);
  });
  it("gilt, wenn das Dokument in der Liste des Eingangs steht; die Query zählt nicht", () => {
    expect(ausEingang({ ids: ["a", "b"], zurueck: eingang }, "a", false)).toBe(true);
    expect(ausEingang({ ids: ["a", "b"], zurueck: `${eingang}?x=1` }, "b", false)).toBe(true);
  });
  it("erkennt den Eingang unter einem Unterpfad", () => {
    vi.stubEnv("BASE_URL", "/belegt/");
    try {
      expect(ausEingang({ ids: ["a"], zurueck: "/belegt/eingang" }, "a", false)).toBe(true);
      expect(ausEingang({ ids: ["a"], zurueck: "/eingang" }, "a", false)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("gilt nicht für das Archiv, fremde IDs oder ohne Liste", () => {
    expect(ausEingang({ ids: ["a"], zurueck: `${import.meta.env.BASE_URL}archiv?tags=x` }, "a", false)).toBe(false);
    expect(ausEingang({ ids: ["a"], zurueck: eingang }, "x", false)).toBe(false);
    expect(ausEingang(null, "a", false)).toBe(false);
  });
});
