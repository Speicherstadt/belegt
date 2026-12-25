import { describe, expect, it } from "vitest";
import {
  type ArchiveView,
  EMPTY_VIEW,
  normalizeParams,
  sortOf,
  viewFromParams,
  viewSearch,
  viewToParams,
  withSort,
} from "./archive-view.ts";

const TAG_A = "11111111-1111-4111-8111-111111111111";
const TAG_B = "22222222-2222-4222-8222-222222222222";
const FIELD = "33333333-3333-4333-8333-333333333333";

describe("Ansicht des Archivs als URL", () => {
  it("ohne Parameter ist alles Vorgabe, und die Vorgabe ergibt keine Parameter", () => {
    expect(viewFromParams({})).toEqual(EMPTY_VIEW);
    expect(viewToParams(EMPTY_VIEW)).toEqual({});
    expect(viewSearch(EMPTY_VIEW)).toBe("");
  });

  it("hin und zurück bleibt jede Angabe erhalten", () => {
    const view = {
      ...EMPTY_VIEW,
      suche: "Strom 2026",
      gruppe: "pflicht" as const,
      tags: [TAG_A, TAG_B],
      tagModus: "einer" as const,
      dokumenttyp: "ohne",
      feld: { feldId: FIELD, art: "bereich" as const, text: "", von: "10,00", bis: "1.234,56" },
      sortierung: "frist" as const,
      darstellung: "kacheln" as const,
      proSeite: 100,
    };
    const params = viewToParams(view);
    expect(params).toEqual({
      suche: "Strom 2026",
      gruppe: "pflicht",
      tags: `${TAG_A},${TAG_B}`,
      tagModus: "einer",
      dokumenttyp: "ohne",
      feld: FIELD,
      feldArt: "bereich",
      feldVon: "10,00",
      feldBis: "1.234,56",
      sortierung: "frist",
      darstellung: "kacheln",
      proSeite: "100",
    });
    expect(viewFromParams(params)).toEqual(view);
    // Über eine echte Adresse
    const search = new URLSearchParams(viewSearch(view));
    expect(viewFromParams(Object.fromEntries(search))).toEqual(view);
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
    expect(normalizeParams({ feld: FIELD, feldArt: "enthaelt", feldText: " Vertrag ", feldVon: "1" })).toEqual({
      feld: FIELD,
      feldArt: "enthaelt",
      feldText: "Vertrag",
    });
    expect(normalizeParams({ feld: FIELD, feldText: "weg" })).toEqual({ feld: FIELD });
  });

  it("unbekannte Parameter verschwinden beim Normalisieren", () => {
    expect(normalizeParams({ suche: " a ", fremd: "x", seite: "3" })).toEqual({ suche: "a" });
  });
});

describe("Sortierung", () => {
  const view = (suche: string, sortierung: ArchiveView["sortierung"] = "") => ({ ...EMPTY_VIEW, suche, sortierung });

  it("ohne Wahl: mit Suchtext die besten Treffer, sonst zuletzt Eingegangenes, auch nur mit Kürzeln für Mails", () => {
    expect(sortOf(view(""))).toBe("neu");
    expect(sortOf(view("  "))).toBe("neu");
    expect(sortOf(view("Strom"))).toBe("treffer");
    expect(sortOf(view("von:stadtwerke"))).toBe("neu");
    expect(sortOf(view("von:stadtwerke Strom"))).toBe("treffer");
  });

  it("eine Wahl gilt mit und ohne Suchtext; „neu“ mit Suchtext steht in der Adresse", () => {
    expect(sortOf(view("Strom", "alt"))).toBe("alt");
    expect(viewToParams(view("Strom", "neu"))).toEqual({ suche: "Strom", sortierung: "neu" });
    expect(sortOf(viewFromParams({ suche: "Strom", sortierung: "neu" }))).toBe("neu");
    expect(viewToParams(view("", "neu"))).toEqual({});
  });

  it("„treffer“ ist mit Suchtext die Vorgabe und ohne ihn „neu“; beides steht nicht in der Adresse", () => {
    expect(viewToParams(view("Strom", "treffer"))).toEqual({ suche: "Strom" });
    expect(viewToParams(view("", "treffer"))).toEqual({});
    expect(sortOf(view("", "treffer"))).toBe("neu");
    expect(withSort(view("Strom", "alt"), "treffer").sortierung).toBe("");
    expect(withSort(view("Strom"), "neu").sortierung).toBe("neu");
    expect(withSort(view("", "alt"), "neu").sortierung).toBe("");
  });
});

describe("Datumsfilter in der Ansicht", () => {
  it("hält Art, Schnellwahl und eigenen Zeitraum in der Adresse", () => {
    const view = {
      ...EMPTY_VIEW,
      datumArt: "eingegangen" as const,
      zeitraum: "eigen" as const,
      datumVon: "2026-01-01",
      datumBis: "2026-01-31",
    };
    const params = viewToParams(view);
    expect(params).toEqual({
      datum: "eingegangen",
      zeitraum: "eigen",
      datumVon: "2026-01-01",
      datumBis: "2026-01-31",
    });
    expect(viewFromParams(params)).toEqual(view);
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

describe("Mail-Filter in der Ansicht", () => {
  it("hält Von, An, Betreff und Anhang in der Adresse, leere Angaben nicht", () => {
    const params = { mailFrom: "mueller", mailTo: "@example.org", mailSubject: "Dach neu", mailAttachment: "1" };
    const view = { ...EMPTY_VIEW, ...params, mailAttachment: true };
    expect(viewToParams(view)).toEqual(params);
    expect(viewFromParams(params)).toEqual(view);
    expect(normalizeParams({ mailFrom: "  ", mailTo: " a ", mailAttachment: "ja" })).toEqual({ mailTo: "a" });
  });
});

describe("Darstellung", () => {
  it("kennt Liste, Kacheln und kompakte Kacheln", () => {
    expect(viewFromParams({ darstellung: "kompakt" }).darstellung).toBe("kompakt");
    expect(viewToParams({ ...EMPTY_VIEW, darstellung: "kompakt" })).toEqual({ darstellung: "kompakt" });
    expect(viewFromParams({ darstellung: "riesig" }).darstellung).toBeNull();
  });
});
