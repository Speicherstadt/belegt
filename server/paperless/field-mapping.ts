import { createHash } from "node:crypto";
import { type FieldType, VALUE_LIMIT } from "../../shared/organization.ts";

/*
 * Abbildung von Paperless-ngx auf Belegt, gleich für API und Export (rein, ohne Datenbank). Die Feldtypen stehen in
 * paperless-ngx src/documents/models.py (CustomField.FieldDataType), die Speicherung der Werte in
 * CustomFieldInstance.TYPE_TO_DATA_STORE_NAME_MAP, die Prüfung eines Betrags in src/documents/serialisers.py
 * (CustomFieldInstanceSerializer.validate: „EUR12.50“ oder ältere Zahlen wie „12.5“).
 */

/** Ein eigenes Feld aus Paperless-ngx; optionen nur bei select, waehrung nur bei monetary (extra_data) */
export interface PaperlessField {
  id: number;
  name: string;
  type: string;
  options: { id: string; label: string }[];
  currency: string | null;
}

/** Wie ein Paperless-Feld in Belegt ankommt; hinweis, wenn es nicht eins zu eins geht */
export interface FieldMapping {
  type: FieldType;
  options: string[];
  warning: string | null;
}

/** Optionen einer Auswahl in Belegt: 1 bis 100 Zeichen, ohne Groß- und Kleinschreibung eindeutig, höchstens 50 */
function areValidOptions(labels: string[]): boolean {
  const trimmed = labels.map((l) => l.trim());
  return (
    trimmed.length >= 1 &&
    trimmed.length <= 50 &&
    trimmed.every((l) => l.length >= 1 && l.length <= 100) &&
    new Set(trimmed.map((l) => l.toLowerCase())).size === trimmed.length
  );
}

/**
 * Feldtyp in Belegt: string und longtext → Text, integer → Zahl, monetary → Betrag, date → Datum, boolean → Ja/Nein,
 * select → Auswahl, url → Link. Kommazahlen, Verweise auf Dokumente und unbekannte Typen werden Text, mit Hinweis.
 */
export function mapField(f: PaperlessField): FieldMapping {
  const text = (warning: string | null): FieldMapping => ({ type: "text", options: [], warning: warning });
  switch (f.type) {
    case "string":
    case "longtext":
      return text(null);
    case "integer":
      return { type: "zahl", options: [], warning: null };
    case "monetary":
      return { type: "betrag", options: [], warning: null };
    case "date":
      return { type: "datum", options: [], warning: null };
    case "boolean":
      return { type: "ja_nein", options: [], warning: null };
    case "url":
      return { type: "link", options: [], warning: null };
    case "select": {
      const labels = f.options.map((o) => o.label.trim());
      return areValidOptions(labels)
        ? { type: "auswahl", options: labels, warning: null }
        : text(
            `Feld „${f.name}“: Die Optionen passen nicht in eine Auswahl (1 bis 50, je bis 100 Zeichen), als Text übernommen`,
          );
    }
    case "float":
      return text(`Feld „${f.name}“ (Kommazahl) als Text übernommen`);
    case "documentlink":
      return text(`Feld „${f.name}“ (Verweis auf Dokumente) als Text mit den Paperless-IDs übernommen`);
    default:
      return text(`Feld „${f.name}“ hat einen unbekannten Typ (${f.type}), als Text übernommen`);
  }
}

/**
 * Betrag aus Paperless-ngx als ganze Cent in Euro: „EUR12.50“, „EUR-3.10“ oder ohne Währung („12.5“, dann gilt die
 * Vorgabe des Feldes, sonst Euro). Nur aus den Ziffern gerechnet, nie mit einer Fließkommazahl. Andere Währungen gehen
 * nicht in einen Betrag; dann ein Grund.
 */
export function parsePaperlessCents(
  value: unknown,
  defaultCurrency: string | null,
): { cent: number } | { reason: string } {
  const t = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const match = /^([A-Z]{3})?(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!match) return { reason: `kein Betrag: ${t || String(value)}` };
  const [, currency, minus, euro, cent = ""] = match;
  const w = currency ?? (defaultCurrency || "EUR");
  if (w !== "EUR") return { reason: `andere Währung als Euro: ${t}` };
  const digits = `${euro}${cent.padEnd(2, "0")}`.replace(/^0+(?=\d)/, "");
  if (digits.length > String(VALUE_LIMIT).length || Number(digits) > VALUE_LIMIT)
    return { reason: `Betrag zu groß: ${t}` };
  const n = Number(digits);
  return { cent: minus && n !== 0 ? -n : n };
}

/** Ein Wert für ein Feld in Belegt, oder Text für die Notiz, wenn er dort nicht hineinpasst; null bei leerem Wert */
export type MappedFieldValue = { value: string | number | boolean } | { note: string } | null;

/** Der Wert eines Paperless-Feldes für das Feld in Belegt mit dem Typ ziel */
export function mapFieldValue(f: PaperlessField, targetType: FieldType, value: unknown): MappedFieldValue {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0))
    return null;
  const asNote = (reason?: string) => ({ note: `${f.name}: ${displayValue(value)}${reason ? ` (${reason})` : ""}` });
  if (f.type === "select") {
    // Neu: die ID der Option; ältere Versionen speicherten den Index in einer Liste von Texten
    const label = f.options.find((o) => o.id === String(value))?.label.trim();
    if (!label) return asNote("unbekannte Option");
    return { value: label };
  }
  if (f.type === "monetary" && targetType === "betrag") {
    const r = parsePaperlessCents(value, f.currency);
    return "cent" in r ? { value: r.cent } : asNote(r.reason);
  }
  if (f.type === "documentlink") return { value: `Paperless-ngx: ${(value as unknown[]).join(", ")}` };
  if (targetType === "zahl")
    return typeof value === "number" && Number.isInteger(value) ? { value } : asNote("keine ganze Zahl");
  if (targetType === "ja_nein") return typeof value === "boolean" ? { value } : asNote("weder ja noch nein");
  if (targetType === "datum") {
    const date = parsePaperlessDate(String(value));
    return date ? { value: date } : asNote("kein Datum");
  }
  const t = displayValue(value);
  // Text in Belegt hat höchstens 1000 Zeichen; Längeres geht vollständig in die Notiz
  if (targetType === "text" && t.length > 1000) return asNote("länger als 1000 Zeichen");
  return { value: t };
}

const displayValue = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * Tag der Entstehung aus created: neuere Versionen liefern ein Datum („2026-03-01“, models.Document.created ist ein
 * DateField), ältere einen Zeitpunkt; der wird in deutscher Zeit genommen
 */
export function parsePaperlessDate(created: string | null | undefined): string | null {
  if (!created) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(created)) return validDate(created);
  const d = new Date(created);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d);
}

function validDate(t: string): string | null {
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
}

/**
 * Prüfsumme aus Paperless-ngx gegen die geladenen Bytes: Seit der Migration 0016_sha256_checksums ist es der SHA-256
 * (src/documents/utils.py, compute_checksum), davor der MD5; die Länge sagt, welcher.
 */
export function matchesChecksum(bytes: Uint8Array, checksum: string): boolean {
  const p = checksum.trim().toLowerCase();
  const algorithm = p.length === 32 ? "md5" : p.length === 64 ? "sha256" : null;
  if (!algorithm) return false;
  return createHash(algorithm).update(bytes).digest("hex") === p;
}

/** Eine Notiz aus Paperless-ngx: der Text, darunter Autor und Zeitpunkt von dort; höchstens 5000 Zeichen */
export function formatImportedNote(text: string, author: string | null, created: string | null): string {
  const suffix = `\n\n(Paperless-ngx: ${author || "unbekannt"}${created ? `, ${created}` : ""})`;
  const content = text.trim();
  const available = 5000 - suffix.length;
  return `${content.length > available ? `${content.slice(0, available - 1)}…` : content}${suffix}`;
}

/** Werte, die in kein Feld passten, als eine Notiz; höchstens 5000 Zeichen */
export function formatUnmappedFieldsNote(lines: string[]): string | null {
  if (!lines.length) return null;
  const t = `Aus Paperless-ngx, ohne passendes Feld:\n${lines.join("\n")}`;
  return t.length > 5000 ? `${t.slice(0, 4999)}…` : t;
}
