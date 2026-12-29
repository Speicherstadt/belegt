import { sanitizeStoredText } from "../content/invoice.ts";
import type { PaperlessField } from "./field-mapping.ts";
import type { PaperlessDocument } from "./import-document.ts";

/*
 * manifest.json aus dem document_exporter von Paperless-ngx (src/documents/management/commands/document_exporter.py):
 * eine Liste von Datensätzen im Format der Django-Serialisierung ({model, pk, fields}). Belegt liest nur Dokumente,
 * Korrespondenten, Dokumenttypen, Tags, eigene Felder mit ihren Werten, Notizen und die Namen der Benutzer; alles andere
 * (Passwörter, Postfächer, Tokens) ignoriert es. Mit --split-manifest stehen Dokument, Notizen und Feldwerte je
 * Dokument in einer eigenen Datei „…-manifest.json“; dann kommen mehrere Listen. Das Original eines Dokuments steht
 * unter __exported_file_name__ (documents/settings.py, EXPORTER_FILE_NAME), seine Prüfsumme in fields.checksum.
 */

export const EXPORTED_FILE_NAME = "__exported_file_name__";

export type ExportedDocument = PaperlessDocument & { fileName: string | null };

export interface ParsedExport {
  fields: PaperlessField[];
  documents: ExportedDocument[];
  /** Dokumente im Papierkorb von Paperless-ngx, nicht übernommen */
  trashCount: number;
}

type ManifestRecord = { model: string; pk: number; fields: Record<string, unknown>; [EXPORTED_FILE_NAME]?: unknown };

const text = (x: unknown): string | null => (typeof x === "string" ? x : null);
const integer = (x: unknown): number | null => (typeof x === "number" && Number.isInteger(x) ? x : null);

function isRecord(x: unknown): x is ManifestRecord {
  const s = x as ManifestRecord;
  return (
    typeof s === "object" &&
    s !== null &&
    typeof s.model === "string" &&
    integer(s.pk) !== null &&
    typeof s.fields === "object" &&
    s.fields !== null
  );
}

/** Optionen einer Auswahl: neu [{id, label}], älter eine Liste von Texten, deren Index der Wert ist */
export function readSelectOptions(extra: unknown): { id: string; label: string }[] {
  const options = (extra as { select_options?: unknown } | null)?.select_options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((o, i) => {
    if (typeof o === "string") return [{ id: String(i), label: o }];
    const id = (o as { id?: unknown })?.id;
    const label = text((o as { label?: unknown })?.label);
    return label !== null && (typeof id === "string" || typeof id === "number") ? [{ id: String(id), label }] : [];
  });
}

export const readDefaultCurrency = (extra: unknown) =>
  text((extra as { default_currency?: unknown } | null)?.default_currency);

/** Spalte des Wertes je Typ, wie CustomFieldInstance.TYPE_TO_DATA_STORE_NAME_MAP (src/documents/models.py) */
const VALUE_FIELD: Record<string, string> = {
  string: "value_text",
  url: "value_url",
  date: "value_date",
  boolean: "value_bool",
  integer: "value_int",
  float: "value_float",
  monetary: "value_monetary",
  documentlink: "value_document_ids",
  select: "value_select",
  longtext: "value_long_text",
};

/** Die Datensätze aus einer oder mehreren Manifest-Dateien als Dokumente mit Namen statt IDs */
export function parseManifest(parts: unknown[]): ParsedExport {
  const records = parts.flatMap((t) => {
    if (!Array.isArray(t)) throw new Error("manifest.json ist keine Liste");
    return t.filter(isRecord);
  });
  const lookupNames = (model: string, field: string) =>
    new Map(records.filter((s) => s.model === model).map((s) => [s.pk, text(s.fields[field]) ?? ""]));
  const correspondents = lookupNames("documents.correspondent", "name");
  const documentTypes = lookupNames("documents.documenttype", "name");
  const tags = lookupNames("documents.tag", "name");
  const users = lookupNames("auth.user", "username");
  const fields: PaperlessField[] = records
    .filter((s) => s.model === "documents.customfield")
    .map((s) => ({
      id: s.pk,
      name: text(s.fields.name) ?? `Feld ${s.pk}`,
      type: text(s.fields.data_type) ?? "string",
      options: readSelectOptions(s.fields.extra_data),
      currency: readDefaultCurrency(s.fields.extra_data),
    }));
  const fieldTypeById = new Map(fields.map((f) => [f.id, f.type]));

  const groupByDocument = <T>(model: string, convert: (s: ManifestRecord) => T | null) => {
    const m = new Map<number, T[]>();
    for (const s of records) {
      const d = integer(s.fields.document);
      if (s.model !== model || d === null || s.fields.deleted_at) continue;
      const value = convert(s);
      if (value !== null) m.set(d, [...(m.get(d) ?? []), value]);
    }
    return m;
  };
  const notes = groupByDocument("documents.note", (s) => {
    const t = text(s.fields.note);
    const u = integer(s.fields.user);
    return t ? { text: t, author: u === null ? null : (users.get(u) ?? null), created: text(s.fields.created) } : null;
  });
  const values = groupByDocument("documents.customfieldinstance", (s) => {
    const fieldId = integer(s.fields.field);
    if (fieldId === null) return null;
    const column = VALUE_FIELD[fieldTypeById.get(fieldId) ?? ""];
    return { fieldId: fieldId, value: column ? s.fields[column] : null };
  });

  const allDocuments = records.filter((s) => s.model === "documents.document");
  const activeDocuments = allDocuments.filter((s) => !s.fields.deleted_at);
  // Versionen (root_document) gehören zu ihrem Stamm; übernommen wird die neueste, wie Paperless-ngx sie zeigt
  // (src/documents/versioning.py, sort_versions_newest_first)
  const versions = new Map<number, ManifestRecord[]>();
  for (const s of activeDocuments) {
    const rootId = integer(s.fields.root_document);
    if (rootId !== null) versions.set(rootId, [...(versions.get(rootId) ?? []), s]);
  }
  const roots = activeDocuments.filter((s) => integer(s.fields.root_document) === null);
  const documents = roots.map((s): ExportedDocument => {
    const latest = [s, ...(versions.get(s.pk) ?? [])].sort(
      (a, b) => (integer(b.fields.version_index) ?? 0) - (integer(a.fields.version_index) ?? 0) || b.pk - a.pk,
    )[0]!;
    const f = s.fields;
    const fileName = text(latest[EXPORTED_FILE_NAME]);
    const ids = (x: unknown) => (Array.isArray(x) ? x.filter((i): i is number => integer(i) !== null) : []);
    const name = (m: Map<number, string>, id: unknown) => (integer(id) === null ? null : (m.get(id as number) ?? null));
    return {
      id: s.pk,
      title: text(f.title),
      correspondent: name(correspondents, f.correspondent),
      documentType: name(documentTypes, f.document_type),
      tags: ids(f.tags).flatMap((t) => (tags.get(t) ? [tags.get(t)!] : [])),
      created: text(f.created),
      asn: integer(f.archive_serial_number),
      originalFileName:
        text(latest.fields.original_filename) ?? (fileName ? (fileName.split("/").pop() ?? null) : null),
      checksum: text(latest.fields.checksum),
      notes: notes.get(s.pk) ?? [],
      fields: values.get(s.pk) ?? [],
      fileName,
    };
  });
  return {
    fields,
    documents,
    trashCount: allDocuments.filter((s) => s.fields.deleted_at && !s.fields.root_document).length,
  };
}

/**
 * JSON von Paperless-ngx (Manifest und API) ohne Zeichen, die Postgres nicht speichert (U+0000, einzelne Surrogate):
 * Paperless-ngx mit SQLite oder MariaDB hat sie in Titeln, Namen und Notizen; sonst scheiterte jedes Speichern daran
 */
export const parseManifestJson = (text: string): unknown =>
  JSON.parse(text, (_key, value) => (typeof value === "string" ? sanitizeStoredText(value) : value));

/** Namen der Manifest-Dateien in einem Export: manifest.json und mit --split-manifest die „…-manifest.json“ */
export const isManifestName = (name: string) => name === "manifest.json" || name.endsWith("-manifest.json");
