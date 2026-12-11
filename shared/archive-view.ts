/*
 * Der Zustand der Archivliste als URL-Suchparameter: Suche, Gruppe, Tags mit Modus, Dokumenttyp, Korrespondent, ein
 * Feldfilter, Zeitraum,
 * Sortierung, Darstellung und Einträge je Seite. Dieselbe Form steht in einer gespeicherten Ansicht
 * (server/archivansichten/), damit eine Ansicht nur ein Link ist und sich teilen lässt. Alles sind einfache Texte, mehrere
 * Tags mit Komma getrennt; Unbekanntes oder Ungültiges fällt auf die Vorgabe zurück, statt die Seite zu brechen.
 */

import { DATE_KINDS, DATE_RANGES, type DateKind, type DateRange } from "./date-range.ts";

export const LIST_GROUPS = [
  "alle",
  "offen",
  "pflicht",
  "freiwillig",
  "frei",
  "loeschbar",
  "geloescht",
  "erechnung_ungueltig",
] as const;
export type ListGroup = (typeof LIST_GROUPS)[number];

/** neu: zuletzt eingegangen zuerst (Vorgabe); alt: zuerst eingegangen; titel: nach Titel oder Dateiname; entstanden:
 * Tag der Entstehung, neueste zuerst; frist: Fristende, das nächste zuerst */
export const SORT_ORDERS = ["neu", "alt", "titel", "entstanden", "frist"] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

export const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 50;

export interface FieldFilterState {
  feldId: string;
  art: "gesetzt" | "enthaelt" | "bereich";
  text: string;
  von: string;
  bis: string;
}

export interface ArchiveView {
  suche: string;
  gruppe: ListGroup;
  tags: string[];
  tagModus: "alle" | "einer";
  /** Ausgeschlossene Tags: Dokumente mit einem davon fallen weg */
  tagsNicht: string[];
  /** Nur Dokumente ohne jeden Tag */
  ohneTags: boolean;
  /** ID eines Dokumenttyps, „ohne“ oder leer für alle */
  dokumenttyp: string;
  /** ID eines Korrespondenten, „ohne“ oder leer für alle */
  korrespondent: string;
  feld: FieldFilterState | null;
  /** Welcher Tag gefiltert wird: Entstehung (Vorgabe) oder Eingang */
  datumArt: DateKind;
  /** Schnellwahl oder „eigen“; leer ohne Datumsfilter */
  zeitraum: DateRange;
  /** Nur beim eigenen Zeitraum, JJJJ-MM-TT */
  datumVon: string;
  datumBis: string;
  sortierung: SortOrder;
  /** null: was der Browser sich gemerkt hat */
  darstellung: "liste" | "kacheln" | "kompakt" | null;
  proSeite: number;
}

export const EMPTY_VIEW: ArchiveView = {
  suche: "",
  gruppe: "alle",
  tags: [],
  tagModus: "alle",
  tagsNicht: [],
  ohneTags: false,
  dokumenttyp: "",
  korrespondent: "",
  feld: null,
  datumArt: "entstanden",
  zeitraum: "",
  datumVon: "",
  datumBis: "",
  sortierung: "neu",
  darstellung: null,
  proSeite: DEFAULT_PAGE_SIZE,
};

const TAG = /^\d{4}-\d{2}-\d{2}$/;
const tagOderLeer = (wert: string | undefined) => (wert && TAG.test(wert) ? wert : "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const aus = <T extends string>(liste: readonly T[], wert: string | undefined, vorgabe: T): T =>
  liste.includes(wert as T) ? (wert as T) : vorgabe;
const kurz = (wert: string | undefined, laenge: number) => (wert ?? "").slice(0, laenge);

/** Liest die Ansicht aus Suchparametern; was fehlt oder nicht passt, ist die Vorgabe */
export function viewFromParams(p: Record<string, string | undefined>): ArchiveView {
  const tags = [
    ...new Set(
      (p.tags ?? "")
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter((t) => UUID.test(t)),
    ),
  ].slice(0, 50);
  const tagsNicht = [
    ...new Set(
      (p.tagsNicht ?? "")
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter((t) => UUID.test(t) && !tags.includes(t)),
    ),
  ].slice(0, 50);
  const typ = p.dokumenttyp ?? "";
  const korrespondent = p.korrespondent ?? "";
  const feldId = (p.feld ?? "").toLowerCase();
  const proSeite = Number(p.proSeite);
  const zeitraum = aus(DATE_RANGES, p.zeitraum, "");
  return {
    suche: kurz(p.suche, 500),
    gruppe: aus(LIST_GROUPS, p.gruppe, "alle"),
    tags,
    tagModus: tags.length > 1 ? aus(["alle", "einer"] as const, p.tagModus, "alle") : "alle",
    tagsNicht,
    ohneTags: p.ohneTags === "1",
    dokumenttyp: typ === "ohne" || UUID.test(typ) ? typ.toLowerCase() : "",
    korrespondent: korrespondent === "ohne" || UUID.test(korrespondent) ? korrespondent.toLowerCase() : "",
    feld: UUID.test(feldId)
      ? {
          feldId,
          art: aus(["gesetzt", "enthaelt", "bereich"] as const, p.feldArt, "gesetzt"),
          text: kurz(p.feldText, 200),
          von: kurz(p.feldVon, 40),
          bis: kurz(p.feldBis, 40),
        }
      : null,
    datumArt: aus(DATE_KINDS, p.datum, "entstanden"),
    zeitraum,
    datumVon: zeitraum === "eigen" ? tagOderLeer(p.datumVon) : "",
    datumBis: zeitraum === "eigen" ? tagOderLeer(p.datumBis) : "",
    sortierung: aus(SORT_ORDERS, p.sortierung, "neu"),
    darstellung:
      p.darstellung === "liste" || p.darstellung === "kacheln" || p.darstellung === "kompakt" ? p.darstellung : null,
    proSeite: PAGE_SIZE_OPTIONS.includes(proSeite as 25) ? proSeite : DEFAULT_PAGE_SIZE,
  };
}

/** Die Suchparameter einer Ansicht, nur was von der Vorgabe abweicht, in fester Reihenfolge */
export function viewToParams(a: ArchiveView): Record<string, string> {
  const p: Record<string, string> = {};
  if (a.suche.trim()) p.suche = a.suche.trim();
  if (a.gruppe !== "alle") p.gruppe = a.gruppe;
  if (a.tags.length) p.tags = a.tags.join(",");
  if (a.tags.length > 1 && a.tagModus === "einer") p.tagModus = "einer";
  if (a.tagsNicht.length) p.tagsNicht = a.tagsNicht.join(",");
  if (a.ohneTags) p.ohneTags = "1";
  if (a.dokumenttyp) p.dokumenttyp = a.dokumenttyp;
  if (a.korrespondent) p.korrespondent = a.korrespondent;
  if (a.feld) {
    p.feld = a.feld.feldId;
    if (a.feld.art !== "gesetzt") p.feldArt = a.feld.art;
    if (a.feld.art === "enthaelt" && a.feld.text.trim()) p.feldText = a.feld.text.trim();
    if (a.feld.art === "bereich") {
      if (a.feld.von.trim()) p.feldVon = a.feld.von.trim();
      if (a.feld.bis.trim()) p.feldBis = a.feld.bis.trim();
    }
  }
  if (a.zeitraum) {
    if (a.datumArt !== "entstanden") p.datum = a.datumArt;
    p.zeitraum = a.zeitraum;
    if (a.zeitraum === "eigen") {
      if (a.datumVon) p.datumVon = a.datumVon;
      if (a.datumBis) p.datumBis = a.datumBis;
    }
  }
  if (a.sortierung !== "neu") p.sortierung = a.sortierung;
  if (a.darstellung) p.darstellung = a.darstellung;
  if (a.proSeite !== DEFAULT_PAGE_SIZE) p.proSeite = String(a.proSeite);
  return p;
}

/** Bringt beliebige Parameter in die feste Form (für das Speichern einer Ansicht) */
export const normalizeParams = (p: Record<string, string | undefined>) => viewToParams(viewFromParams(p));

/** Suchteil einer Adresse (?…) zur Ansicht, leer ohne Abweichung von der Vorgabe */
export function viewSearch(a: ArchiveView): string {
  const text = new URLSearchParams(viewToParams(a)).toString();
  return text ? `?${text}` : "";
}
