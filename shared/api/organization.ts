import type { correspondentsTable, documentTypesTable, fieldsTable, tags } from "../../server/db/schema.ts";
import type { FieldType, FieldValue } from "../organization.ts";
import type { RetentionKind } from "../retention.ts";

/*
 * Antworten zu Tags, Dokumenttypen, Korrespondenten und eigenen Feldern (docs/api.md). Zeilen kommen aus dem
 * Drizzle-Schema; der Server baut seine Antworten mit diesen Typen, die Oberfläche liest sie über Serialized.
 */

type TagRow = typeof tags.$inferSelect;

/** Zuordnungsregel an Tag, Dokumenttyp oder Korrespondent (shared/matching.ts) */
export type Matching = Pick<TagRow, "abgleich" | "abgleichText" | "grossKleinEgal">;

export type Tag = TagRow;
export type TagShort = Pick<TagRow, "id" | "name" | "farbe">;
export type DocumentType = typeof documentTypesTable.$inferSelect;
export type Correspondent = typeof correspondentsTable.$inferSelect;
export type Field = Omit<typeof fieldsTable.$inferSelect, "typ"> & { typ: FieldType };

/** Ein Eintrag der Liste mit der Zahl der Dokumente, die der Zugang sieht */
export type Counted<T> = T & { anzahl: number };

/** Kurz benannt: Dokumenttyp oder Korrespondent eines Dokuments mit heutigem Namen */
export interface Named {
  id: string;
  name: string;
}

/** Ein Feldwert eines Dokuments mit Name und Typ des Felds */
export interface FieldEntry {
  feldId: string;
  name: string;
  typ: FieldType;
  wert: FieldValue;
}

/** Tags, Dokumenttyp, Korrespondent und Feldwerte eines Dokuments */
export interface Organization {
  tags: TagShort[];
  dokumenttyp: { id: string; name: string; vorgabeArt: RetentionKind | null } | null;
  /** Korrespondent aus der Liste, mit seinem heutigen Namen */
  korrespondent: Named | null;
  felder: FieldEntry[];
}

/** Vorschlag für Tags, Dokumenttyp, Korrespondent und Feldwerte aus einer Regel oder vom Sprachmodell, mit Namen */
export interface ResolvedSuggestion {
  tags: TagShort[];
  dokumenttyp: Named | null;
  korrespondent: Named | null;
  felder: FieldEntry[];
}

/** Ergebnis der Sammelbearbeitung je Dokument */
export type BulkResult = { id: string; ok: true; eingeordnet: boolean } | { id: string; ok: false; fehler: string };

export interface BulkResponse {
  ok: boolean;
  ergebnisse: BulkResult[];
}

/** Antwort, die nur bestätigt (Löschen, Widerrufen) */
export interface Ok {
  ok: true;
}
