/*
 * Der Zustand der Archivliste als URL-Suchparameter: Suche, Gruppe, Tags mit Modus, Dokumenttyp, Korrespondent, ein
 * Feldfilter, Zeitraum, Angaben einer Mail,
 * Sortierung, Darstellung und Einträge je Seite. Dieselbe Form steht in einer gespeicherten Ansicht
 * (server/archive-views/), damit eine Ansicht nur ein Link ist und sich teilen lässt. Alles sind einfache Texte, mehrere
 * Tags mit Komma getrennt; Unbekanntes oder Ungültiges fällt auf die Vorgabe zurück, statt die Seite zu brechen.
 */

import { DATE_KINDS, DATE_RANGES, type DateKind, type DateRange } from "./date-range.ts";
import { MAIL_FILTER_MAX, parseMailSearch } from "./mail-search.ts";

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
 * Tag der Entstehung, neueste zuerst; frist: Fristende, das nächste zuerst; treffer: beste Treffer zuerst (Vorgabe im
 * Archiv, sobald es einen Suchtext gibt; ohne ihn wie neu) */
export const SORT_ORDERS = ["neu", "alt", "titel", "entstanden", "frist", "treffer"] as const;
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
  /** Mails nach Absender, Empfänger (An und Cc), Betreff und Anhang (shared/mail-search.ts) */
  mailFrom: string;
  mailTo: string;
  mailSubject: string;
  mailAttachment: boolean;
  /** Leer, solange niemand eine gewählt hat: dann gilt defaultSort */
  sortierung: SortOrder | "";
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
  mailFrom: "",
  mailTo: "",
  mailSubject: "",
  mailAttachment: false,
  sortierung: "",
  darstellung: null,
  proSeite: DEFAULT_PAGE_SIZE,
};

/** Ohne Wahl: mit Suchtext die besten Treffer zuerst, sonst zuletzt Eingegangenes; „von:“ und die übrigen Kürzel filtern nur */
export const defaultSort = ({ suche }: Pick<ArchiveView, "suche">): SortOrder =>
  parseMailSearch(suche).text.trim() ? "treffer" : "neu";

/** Wonach die Liste sortiert: die Wahl, sonst die Vorgabe; „treffer“ ohne Suchtext ist „neu“ */
export const sortOf = (a: Pick<ArchiveView, "suche" | "sortierung">): SortOrder =>
  a.sortierung && a.sortierung !== "treffer" ? a.sortierung : defaultSort(a);

/** Die Ansicht mit dieser Sortierung; wer die Vorgabe wählt, hat keine eigene Wahl mehr */
export const withSort = (a: ArchiveView, sort: SortOrder): ArchiveView => ({
  ...a,
  sortierung: sort === defaultSort(a) ? "" : sort,
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOrEmpty = (value: string | undefined) => (value && ISO_DATE.test(value) ? value : "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pick = <T extends string>(list: readonly T[], value: string | undefined, fallback: T): T =>
  list.includes(value as T) ? (value as T) : fallback;
const truncate = (value: string | undefined, maxLength: number) => (value ?? "").slice(0, maxLength);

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
  const excludedTags = [
    ...new Set(
      (p.tagsNicht ?? "")
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter((t) => UUID.test(t) && !tags.includes(t)),
    ),
  ].slice(0, 50);
  const documentType = p.dokumenttyp ?? "";
  const correspondent = p.korrespondent ?? "";
  const fieldId = (p.feld ?? "").toLowerCase();
  const pageSize = Number(p.proSeite);
  const dateRange = pick(DATE_RANGES, p.zeitraum, "");
  return {
    suche: truncate(p.suche, 500),
    gruppe: pick(LIST_GROUPS, p.gruppe, "alle"),
    tags,
    tagModus: tags.length > 1 ? pick(["alle", "einer"] as const, p.tagModus, "alle") : "alle",
    tagsNicht: excludedTags,
    ohneTags: p.ohneTags === "1",
    dokumenttyp: documentType === "ohne" || UUID.test(documentType) ? documentType.toLowerCase() : "",
    korrespondent: correspondent === "ohne" || UUID.test(correspondent) ? correspondent.toLowerCase() : "",
    feld: UUID.test(fieldId)
      ? {
          feldId: fieldId,
          art: pick(["gesetzt", "enthaelt", "bereich"] as const, p.feldArt, "gesetzt"),
          text: truncate(p.feldText, 200),
          von: truncate(p.feldVon, 40),
          bis: truncate(p.feldBis, 40),
        }
      : null,
    datumArt: pick(DATE_KINDS, p.datum, "entstanden"),
    zeitraum: dateRange,
    datumVon: dateRange === "eigen" ? dateOrEmpty(p.datumVon) : "",
    datumBis: dateRange === "eigen" ? dateOrEmpty(p.datumBis) : "",
    mailFrom: truncate(p.mailFrom, MAIL_FILTER_MAX),
    mailTo: truncate(p.mailTo, MAIL_FILTER_MAX),
    mailSubject: truncate(p.mailSubject, MAIL_FILTER_MAX),
    mailAttachment: p.mailAttachment === "1",
    sortierung: pick<SortOrder | "">(SORT_ORDERS, p.sortierung, ""),
    darstellung:
      p.darstellung === "liste" || p.darstellung === "kacheln" || p.darstellung === "kompakt" ? p.darstellung : null,
    proSeite: PAGE_SIZE_OPTIONS.includes(pageSize as 25) ? pageSize : DEFAULT_PAGE_SIZE,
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
  for (const name of ["mailFrom", "mailTo", "mailSubject"] as const) if (a[name].trim()) p[name] = a[name].trim();
  if (a.mailAttachment) p.mailAttachment = "1";
  if (sortOf(a) !== defaultSort(a)) p.sortierung = sortOf(a);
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
