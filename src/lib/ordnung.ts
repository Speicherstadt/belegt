import { type DateRange, dateRangeBounds } from "../../shared/date-range.ts";
import { type FieldType, type FieldValue, parseAmount } from "../../shared/organization.ts";
import { m } from "../paraglide/messages.js";
import type { Feld, ListenFilter } from "./api.ts";
import { betrag, tag } from "./format.ts";

export const FELDTYP_LABEL: Record<FieldType, () => string> = {
  text: () => m.field_type_text(),
  zahl: () => m.field_type_number(),
  betrag: () => m.field_type_amount(),
  datum: () => m.field_type_date(),
  ja_nein: () => m.field_type_bool(),
  auswahl: () => m.field_type_choice(),
  link: () => m.field_type_link(),
};

/** Name eines Felds als Beschriftung, bei Beträgen mit der Währung */
export const feldLabel = (f: Feld) => (f.typ === "betrag" ? `${f.name} (EUR)` : f.name);

export const DATE_RANGE_LABEL: Record<DateRange, () => string> = {
  "": () => m.date_filter_any(),
  "7t": () => m.date_filter_7d(),
  "30t": () => m.date_filter_30d(),
  jahr: () => m.date_filter_year(),
  vorjahr: () => m.date_filter_last_year(),
  eigen: () => m.date_filter_custom(),
};

/** Ein Feldwert zum Lesen: Betrag mit Euro, Datum nach der Sprache, ja oder nein */
export function feldwertText(typ: FieldType, wert: FieldValue): string {
  if (typ === "betrag" && typeof wert === "number") return betrag(wert, "EUR");
  if (typ === "datum" && typeof wert === "string") return tag(wert);
  if (typ === "ja_nein") return wert ? m.yes() : m.no();
  return String(wert);
}

export const LEERER_FILTER: ListenFilter = {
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
};

/**
 * Grenze eines Bereichs, wie sie der Server liest: Beträge als Cent, denn nur Ziffern hieße dort Cent („100“ wären
 * 1,00 €). Was kein Betrag ist, geht unverändert hin; der Server lehnt es ab
 */
const grenze = (feld: Feld, text: string) => (feld.typ === "betrag" ? String(parseAmount(text) ?? text) : text);

/** Parameter für GET /api/dokumente aus dem Filter der Liste */
export function filterParameter(f: ListenFilter, felder: Feld[]): string {
  const p = new URLSearchParams();
  for (const t of f.tags) p.append("tag", t);
  if (f.tags.length > 1 && f.tagModus === "einer") p.set("tagModus", "einer");
  for (const t of f.tagsNicht) p.append("tagNicht", t);
  if (f.ohneTags) p.set("ohneTags", "1");
  if (f.dokumenttyp) p.set("dokumenttyp", f.dokumenttyp);
  if (f.korrespondent) p.set("korrespondent", f.korrespondent);
  const feld = f.feld && felder.find((x) => x.id === f.feld!.feldId);
  if (f.feld && feld) {
    const name = `feld.${feld.id}`;
    if (f.feld.art === "gesetzt") p.set(name, "gesetzt");
    else if (f.feld.art === "enthaelt" && f.feld.text.trim()) p.set(`${name}.enthaelt`, f.feld.text.trim());
    else if (f.feld.art === "bereich") {
      if (f.feld.von.trim()) p.set(`${name}.von`, grenze(feld, f.feld.von.trim()));
      if (f.feld.bis.trim()) p.set(`${name}.bis`, grenze(feld, f.feld.bis.trim()));
    }
  }
  const { von, bis } = dateRangeBounds(f.zeitraum, { von: f.datumVon, bis: f.datumBis });
  if (von) p.set(`${f.datumArt}Von`, von);
  if (bis) p.set(`${f.datumArt}Bis`, bis);
  for (const name of ["mailFrom", "mailTo", "mailSubject"] as const) if (f[name].trim()) p.set(name, f[name].trim());
  if (f.mailAttachment) p.set("mailAttachment", "1");
  const text = p.toString();
  return text ? `&${text}` : "";
}

/** Welche Filter ein Feld kennt: Text enthält bei Text, Auswahl und Link, von–bis bei Betrag, Zahl und Datum */
export const feldFilterArten = (typ: FieldType): ("gesetzt" | "enthaelt" | "bereich")[] =>
  ["text", "auswahl", "link"].includes(typ)
    ? ["gesetzt", "enthaelt"]
    : ["betrag", "zahl", "datum"].includes(typ)
      ? ["gesetzt", "bereich"]
      : ["gesetzt"];
