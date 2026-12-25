import { m } from "../paraglide/messages.js";
import type { Feld, ListenFilter } from "./api.ts";
import { tag } from "./format.ts";
import { DATE_RANGE_LABEL, feldLabel } from "./ordnung.ts";

interface Named {
  id: string;
  name: string;
}

/** Namen zu den IDs im Filter; fehlt eine Liste, lädt sie noch */
export interface ActiveFilterNames {
  tags?: Named[];
  correspondents?: Named[];
  documentTypes?: Named[];
  fields?: Feld[];
}

/** Ein aktiver Filter als Marke: was gilt und welche Änderung am Filter genau ihn wegnimmt */
export interface ActiveFilter {
  key: string;
  label: string;
  without: Partial<ListenFilter>;
}

/** Gelöschtes aus einem alten Link heißt „unbekannt“, damit es sich trotzdem entfernen lässt */
const nameOf = (list: Named[] | undefined, id: string) =>
  list ? (list.find((e) => e.id === id)?.name ?? m.filter_unknown()) : "…";

const range = (from: string, to: string) => `${from} – ${to}`.trim();

function tagFilters(f: ListenFilter, names: ActiveFilterNames): ActiveFilter[] {
  return [
    ...f.tags.map((id) => ({
      key: `tag-${id}`,
      label: m.filter_chip_tag({ name: nameOf(names.tags, id) }),
      without: { tags: f.tags.filter((t) => t !== id) },
    })),
    ...f.tagsNicht.map((id) => ({
      key: `tag-${id}`,
      label: m.filter_chip_tag_not({ name: nameOf(names.tags, id) }),
      without: { tagsNicht: f.tagsNicht.filter((t) => t !== id) },
    })),
    ...(f.ohneTags ? [{ key: "ohneTags", label: m.filter_tags_without(), without: { ohneTags: false } }] : []),
  ];
}

function choiceFilters(f: ListenFilter, names: ActiveFilterNames): ActiveFilter[] {
  const choice = (id: string, label: string, none: string, list?: Named[]) =>
    id === "ohne" ? none : `${label}: ${nameOf(list, id)}`;
  return [
    ...(f.korrespondent
      ? [
          {
            key: "korrespondent",
            label: choice(f.korrespondent, m.order_party(), m.order_party_none(), names.correspondents),
            without: { korrespondent: "" },
          },
        ]
      : []),
    ...(f.dokumenttyp
      ? [
          {
            key: "dokumenttyp",
            label: choice(f.dokumenttyp, m.order_doctype(), m.order_doctype_none(), names.documentTypes),
            without: { dokumenttyp: "" },
          },
        ]
      : []),
  ];
}

function mailFilters(f: ListenFilter): ActiveFilter[] {
  const texts = [
    { key: "mailFrom", label: m.filter_chip_mail_from },
    { key: "mailTo", label: m.filter_chip_mail_to },
    { key: "mailSubject", label: m.filter_chip_mail_subject },
  ] as const;
  return [
    ...texts
      .filter(({ key }) => f[key].trim())
      .map(({ key, label }) => ({ key, label: label({ wert: f[key].trim() }), without: { [key]: "" } })),
    ...(f.mailAttachment
      ? [{ key: "mailAttachment", label: m.filter_chip_mail_attachment(), without: { mailAttachment: false } }]
      : []),
  ];
}

function fieldFilter(f: ListenFilter, fields?: Feld[]): ActiveFilter[] {
  if (!f.feld) return [];
  const { feldId, art, text, von, bis } = f.feld;
  const field = fields?.find((x) => x.id === feldId);
  // Ein gelöschtes Feld und eine Bedingung ohne Wert filtern nicht (filterParameter), also auch keine Marke
  if (fields && !field) return [];
  if (art === "enthaelt" ? !text.trim() : art === "bereich" && !von.trim() && !bis.trim()) return [];
  const condition =
    art === "gesetzt"
      ? m.filter_field_set()
      : art === "enthaelt"
        ? m.filter_chip_contains({ text: text.trim() })
        : range(von.trim(), bis.trim());
  const name = field ? feldLabel(field) : "…";
  return [{ key: "feld", label: `${name}: ${condition}`, without: { feld: null } }];
}

function dateFilter(f: ListenFilter): ActiveFilter[] {
  if (!f.zeitraum) return [];
  const kind = f.datumArt === "entstanden" ? m.date_filter_created() : m.date_filter_received();
  const days = (iso: string) => (iso ? tag(iso) : "");
  const period =
    f.zeitraum === "eigen" && (f.datumVon || f.datumBis)
      ? range(days(f.datumVon), days(f.datumBis))
      : DATE_RANGE_LABEL[f.zeitraum]();
  return [{ key: "zeitraum", label: `${kind}: ${period}`, without: { zeitraum: "", datumVon: "", datumBis: "" } }];
}

/** Alle aktiven Filter der Archivliste, einzeln entfernbar; Suche und Aufbewahrung stehen sichtbar daneben */
export const activeFilters = (f: ListenFilter, names: ActiveFilterNames): ActiveFilter[] => [
  ...tagFilters(f, names),
  ...choiceFilters(f, names),
  ...mailFilters(f),
  ...fieldFilter(f, names.fields),
  ...dateFilter(f),
];
