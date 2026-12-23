import type { importMappingsTable, importRunsTable, paperlessSourcesTable } from "../../server/db/schema.ts";

/* Antworten zum Umzug aus Paperless-ngx: Quellen, Läufe, Fehler und Zuordnungen (docs/umzug.md) */

/** Eine Instanz von Paperless-ngx; das Token steht nur verschlüsselt in der Datenbank und nie in einer Antwort */
export type PaperlessSource = Omit<typeof paperlessSourcesTable.$inferSelect, "ciphertext">;

type ImportRow = typeof importRunsTable.$inferSelect;

/** Ein Lauf, wie Starten und Hochladen ihn anlegen */
export type NewImportRun = ImportRow;
export type ImportStatus = ImportRow["status"];

/** Ein Lauf der Liste mit seinen Zahlen (GET /api/paperless/importe) */
export interface ImportRun {
  id: string;
  art: ImportRow["art"];
  quelleId: string | null;
  quelle: string | null;
  dateiname: string | null;
  status: ImportStatus;
  gesamt: number | null;
  /** Übernommen, auch die schon vorhandenen und die aus früheren Läufen derselben Quelle */
  uebernommen: number;
  doppelt: number;
  fehler: number;
  meldung: string | null;
  hinweise: string[];
  abbrechen: boolean;
  gestartetVon: string;
  erstelltAm: string;
  begonnenAm: string | null;
  beendetAm: string | null;
}

/** Ein Dokument, das ein Lauf nicht übernehmen konnte */
export interface ImportError {
  paperlessId: number;
  titel: string | null;
  grund: string;
}

/** Dokumenttyp oder Tag aus Paperless-ngx, der beim Import eine Art bestimmt */
export type ImportMapping = typeof importMappingsTable.$inferSelect;
/** Die Arten, die eine Zuordnung setzen kann: alle außer „freiwillig“, das ein eigenes Datum braucht */
export type ImportTargetKind = ImportMapping["zielArt"];
