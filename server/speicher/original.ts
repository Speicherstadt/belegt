import { inArray, like, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { ansichten, archivfassungen, erechnungPruefungen, inhalte, vorschaubilder } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { unavailable } from "../unavailable.ts";

const FINDINGS = { fehlt: "Datei fehlt im Speicher", beschädigt: "Datei im Speicher beschädigt" };

/**
 * Das Original für den Worker (Text, Vorschaubild, Ansicht, Archivfassung, E-Rechnung). Fehlt die Datei oder ist sie
 * beschädigt, steht das am Dokument und hält die übrigen nicht auf; antwortet der Speicher nicht, wirft es unavailable.
 */
export async function loadOriginal(speicher: Umgebung["speicher"], sha256: string): Promise<Uint8Array> {
  const bytes = await speicher.laden(sha256).catch(() => null);
  if (bytes) return new Uint8Array(bytes);
  const finding = await speicher.pruefen(sha256).catch(() => "ok" as const);
  throw finding === "ok" ? unavailable("Speicher nicht erreichbar") : new Error(FINDINGS[finding]);
}

/**
 * Gibt Dokumente wieder frei, an denen ein Fehler des Speichers steht, nicht der Datei: Sie fehlte oder war beschädigt
 * und kann wieder da sein, oder der Datenträger war voll oder S3 weg (so hielt Belegt es bis 0.1.4 fest). Läuft beim
 * Start des Workers, bevor er liest; was noch fehlt, steht danach wieder da. Gibt die Zahl der Einträge zurück.
 */
export async function retryStorageErrors(db: Umgebung["db"]): Promise<number> {
  const storageError = (text: PgColumn | SQL) =>
    or(
      inArray(sql`${text}`, Object.values(FINDINGS)),
      like(sql`${text}`, "S3 Lesen: %"),
      like(sql`${text}`, "ENOSPC: %"),
    );
  const release = async (table: PgTable, text: PgColumn | SQL) =>
    (await db.delete(table).where(storageError(text)).returning({ one: sql`1` })).length;
  const counts = await Promise.all([
    release(inhalte, inhalte.fehler),
    release(vorschaubilder, vorschaubilder.fehler),
    release(ansichten, ansichten.fehler),
    release(archivfassungen, archivfassungen.fehler),
    release(erechnungPruefungen, sql`${erechnungPruefungen.meldungen} -> 0 ->> 'text'`),
  ]);
  return counts.reduce((sum, n) => sum + n, 0);
}
