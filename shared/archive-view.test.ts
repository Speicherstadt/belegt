import { describe, expect, it } from "vitest";
import { EMPTY_VIEW, normalizeParams, viewFromParams, viewSearch, viewToParams } from "./archive-view.ts";

const TAG_A = "11111111-1111-4111-8111-111111111111";
const TAG_B = "22222222-2222-4222-8222-222222222222";
const FELD = "33333333-3333-4333-8333-333333333333";

describe("Ansicht des Archivs als URL", () => {
  it("ohne Parameter ist alles Vorgabe, und die Vorgabe ergibt keine Parameter", () => {
    expect(viewFromParams({})).toEqual(EMPTY_VIEW);
    expect(viewToParams(EMPTY_VIEW)).toEqual({});
    expect(viewSearch(EMPTY_VIEW)).toBe("");
  });

  it("hin und zurück bleibt jede Angabe erhalten", () => {
    const ansicht = {
      ...EMPTY_VIEW,
      suche: "Strom 2026",
      gruppe: "pflicht" as const,
      tags: [TAG_A, TAG_B],
      tagModus: "einer" as const,
      dokumenttyp: "ohne",
      feld: { feldId: FELD, art: "bereich" as const, text: "", von: "10,00", bis: "1.234,56" },
      sortierung: "frist" as const,
      darstellung: "kacheln" as const,
      proSeite: 100,
    };
    const parameter = viewToParams(ansicht);
    expect(parameter).toEqual({
      suche: "Strom 2026",
      gruppe: "pflicht",
      tags: `${TAG_A},${TAG_B}`,
      tagModus: "einer",
      dokumenttyp: "ohne",
      feld: FELD,
      feldArt: "bereich",
      feldVon: "10,00",
      feldBis: "1.234,56",
      sortierung: "frist",
      darstellung: "kacheln",
      proSeite: "100",
    });
    expect(viewFromParams(parameter)).toEqual(ansicht);
    // Über eine echte Adresse
    const suche = new URLSearchParams(viewSearch(ansicht));
    expect(viewFromParams(Object.fromEntries(suche))).toEqual(ansicht);
  });

  it("Ungültiges fällt auf die Vorgabe zurück, doppelte Tags fallen weg", () => {
    const a = viewFromParams({
      gruppe: "irgendwas",
      tags: `${TAG_A},kein-tag,${TAG_A.toUpperCase()}`,
      tagModus: "einer",
      dokumenttyp: "x",
      feld: "kein-feld",
      sortierung: "zufall",
      darstellung: "riesig",
      proSeite: "7",
    });
    expect(a).toEqual({ ...EMPTY_VIEW, tags: [TAG_A] });
    // Der Modus zählt erst ab zwei Tags
    expect(viewToParams(a)).toEqual({ tags: TAG_A });
  });

  it("ein Feldfilter behält nur, was zu seiner Art gehört", () => {
    expect(normalizeParams({ feld: FELD, feldArt: "enthaelt", feldText: " Vertrag ", feldVon: "1" })).toEqual({
      feld: FELD,
      feldArt: "enthaelt",
      feldText: "Vertrag",
    });
    expect(normalizeParams({ feld: FELD, feldText: "weg" })).toEqual({ feld: FELD });
  });

  it("unbekannte Parameter verschwinden beim Normalisieren", () => {
    expect(normalizeParams({ suche: " a ", fremd: "x", seite: "3" })).toEqual({ suche: "a" });
  });
});

describe("Datumsfilter in der Ansicht", () => {
  it("hält Art, Schnellwahl und eigenen Zeitraum in der Adresse", () => {
    const ansicht = {
      ...EMPTY_VIEW,
      datumArt: "eingegangen" as const,
      zeitraum: "eigen" as const,
      datumVon: "2026-01-01",
      datumBis: "2026-01-31",
    };
    const parameter = viewToParams(ansicht);
    expect(parameter).toEqual({
      datum: "eingegangen",
      zeitraum: "eigen",
      datumVon: "2026-01-01",
      datumBis: "2026-01-31",
    });
    expect(viewFromParams(parameter)).toEqual(ansicht);
  });

  it("speichert bei einer Schnellwahl keine festen Tage und verwirft Ungültiges", () => {
    expect(viewToParams({ ...EMPTY_VIEW, zeitraum: "30t", datumVon: "2026-01-01" })).toEqual({
      zeitraum: "30t",
    });
    expect(viewFromParams({ zeitraum: "irgendwann", datum: "morgen", datumVon: "kaputt" })).toEqual(EMPTY_VIEW);
  });
});

describe("Tags ausschließen und ohne Tag", () => {
  it("hält ausgeschlossene Tags und „ohne Tag“ in der Adresse; ein gewählter Tag ist nicht zugleich ausgeschlossen", () => {
    const a = viewFromParams({ tags: TAG_A, tagsNicht: `${TAG_A},${TAG_B}`, ohneTags: "1" });
    expect(a.tagsNicht).toEqual([TAG_B]);
    expect(a.ohneTags).toBe(true);
    expect(viewToParams(a)).toEqual({ tags: TAG_A, tagsNicht: TAG_B, ohneTags: "1" });
  });
});

describe("Darstellung", () => {
  it("kennt Liste, Kacheln und kompakte Kacheln", () => {
    expect(viewFromParams({ darstellung: "kompakt" }).darstellung).toBe("kompakt");
    expect(viewToParams({ ...EMPTY_VIEW, darstellung: "kompakt" })).toEqual({ darstellung: "kompakt" });
    expect(viewFromParams({ darstellung: "riesig" }).darstellung).toBeNull();
  });
});
