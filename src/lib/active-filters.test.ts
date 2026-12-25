import { expect, test } from "vitest";
import { type ArchiveView, EMPTY_VIEW } from "../../shared/archive-view.ts";
import { type ActiveFilterNames, activeFilters } from "./active-filters.ts";
import type { ListenFilter } from "./api.ts";
import { LEERER_FILTER } from "./ordnung.ts";

const names: ActiveFilterNames = {
  tags: [
    { id: "t1", name: "Steuer" },
    { id: "t2", name: "Privat" },
  ],
  correspondents: [{ id: "k1", name: "Stadtwerke" }],
  documentTypes: [{ id: "d1", name: "Vertrag" }],
  fields: [
    { id: "f1", name: "Kunde", typ: "text", optionen: [], erstelltAm: "2026-01-01T00:00:00.000Z" },
    { id: "f2", name: "Summe", typ: "betrag", optionen: [], erstelltAm: "2026-01-01T00:00:00.000Z" },
  ],
};
const labels = (f: Partial<ListenFilter>) => activeFilters({ ...LEERER_FILTER, ...f }, names).map((a) => a.label);

test("ohne Filter gibt es keine Marken, Suche und Gruppe zählen nicht mit", () => {
  expect(labels({})).toEqual([]);
  const view: ArchiveView = { ...EMPTY_VIEW, suche: "x", gruppe: "pflicht" };
  expect(activeFilters(view, names)).toEqual([]);
});

test("jeder Filter bekommt eine lesbare Marke", () => {
  expect(labels({ tags: ["t1"], tagsNicht: ["t2"], ohneTags: true })).toEqual([
    "Tag: Steuer",
    "Nicht: Privat",
    "Ohne Tag",
  ]);
  expect(labels({ korrespondent: "k1", dokumenttyp: "ohne" })).toEqual([
    "Korrespondent: Stadtwerke",
    "Ohne Dokumenttyp",
  ]);
  expect(labels({ mailFrom: " mueller ", mailTo: "", mailSubject: "Dach", mailAttachment: true })).toEqual([
    "Mail von: mueller",
    "Mail Betreff: Dach",
    "Mail mit Anhang",
  ]);
  expect(labels({ zeitraum: "30t", datumArt: "eingegangen" })).toEqual(["Eingegangen: Letzte 30 Tage"]);
  expect(labels({ zeitraum: "eigen", datumVon: "2026-01-02", datumBis: "" })).toEqual(["Entstanden: 02.01.2026 –"]);
});

test("ein Feldfilter nennt Feld und Bedingung", () => {
  const feld = { feldId: "f1", art: "gesetzt" as const, text: "", von: "", bis: "" };
  expect(labels({ feld })).toEqual(["Kunde: ist gesetzt"]);
  expect(labels({ feld: { ...feld, art: "enthaelt", text: "Meier" } })).toEqual(["Kunde: enthält „Meier“"]);
  expect(labels({ feld: { ...feld, feldId: "f2", art: "bereich", von: "10", bis: "20" } })).toEqual([
    "Summe (EUR): 10 – 20",
  ]);
});

test("was nicht filtert, bekommt keine Marke: gelöschtes Feld, Bedingung ohne Wert", () => {
  const feld = { feldId: "f2", art: "bereich" as const, text: "", von: " ", bis: "" };
  expect(labels({ feld })).toEqual([]);
  expect(labels({ feld: { ...feld, feldId: "f1", art: "enthaelt", text: " " } })).toEqual([]);
  expect(labels({ feld: { ...feld, feldId: "weg", art: "gesetzt" } })).toEqual([]);
  // Solange die Felder noch laden, zählt die Marke schon mit
  expect(activeFilters({ ...LEERER_FILTER, feld: { ...feld, art: "gesetzt" } }, {})).toHaveLength(1);
});

test("eine unbekannte ID (gelöschter Tag in einem alten Link) lässt sich trotzdem sehen und entfernen", () => {
  expect(labels({ tags: ["weg"], korrespondent: "weg" })).toEqual(["Tag: unbekannt", "Korrespondent: unbekannt"]);
});

test("without nimmt genau diesen einen Filter weg", () => {
  const f: ListenFilter = {
    ...LEERER_FILTER,
    tags: ["t1", "t2"],
    korrespondent: "k1",
    zeitraum: "eigen",
    datumVon: "2026-01-02",
    mailFrom: "a",
    mailTo: "b",
  };
  const marks = activeFilters(f, names);
  const without = (label: string) => ({ ...f, ...marks.find((x) => x.label === label)!.without });
  expect(without("Tag: Steuer")).toEqual({ ...f, tags: ["t2"] });
  expect(without("Korrespondent: Stadtwerke")).toEqual({ ...f, korrespondent: "" });
  expect(without("Mail von: a")).toEqual({ ...f, mailFrom: "" });
  expect(without("Entstanden: 02.01.2026 –")).toEqual({ ...f, zeitraum: "", datumVon: "", datumBis: "" });
});
