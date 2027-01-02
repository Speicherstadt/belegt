import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Document, ExistingDocument } from "../../shared/api/documents.ts";
import { type DocumentVisibility, visibleDocumentCondition } from "../access/document-visibility.ts";
import { type Transaction, withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { keepFiles } from "../storage/file-locks.ts";
import { type DocumentEnvironment, type DocumentIntake, insertDocument } from "./documents.ts";

/*
 * Doppelte Dateien (docs/eingang.md#doppelte-dateien): Dieselbe Datei (SHA-256 des Originals) kommt nur einmal ins
 * Archiv, gleich ob hochgeladen, aus dem Eingangsordner, über die Schnittstelle oder als Anhang einer Mail. Gelöschte
 * Dokumente (Löschung bestätigt) zählen nicht. Abgeleitete Dokumente und Importe prüfen selbst (server/page-editing/,
 * server/paperless/).
 */

export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Das älteste nicht gelöschte Dokument mit diesem Original, null ohne. Mit eingeschränkter Sicht das älteste, das der
 * Zugang sieht; sieht er keins, nur dass es eins gibt, ohne ID und Archivnummer.
 */
export async function findExistingDocument(
  db: Database | Transaction,
  sha256: string,
  scope?: DocumentVisibility,
): Promise<ExistingDocument | null> {
  const [z] = await db.execute<{ id: string; asn: string; sichtbar: boolean }>(sql`
    select d.id, a.nummer as asn, ${visibleDocumentCondition("d.id", scope, "few")} as sichtbar
      from dokumente d join archivnummern a on a.dokument_id = d.id
     where d.sha256 = ${sha256}
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by 3 desc, d.eingegangen_am, d.id limit 1`);
  if (!z) return null;
  return z.sichtbar ? { id: z.id, asn: Number(z.asn) } : { id: null, asn: null };
}

export type IntakeResult =
  { document: Document; existing?: undefined } | { document?: undefined; existing: ExistingDocument };

/**
 * Nimmt ein Original auf, wenn es noch nicht im Archiv liegt; sonst das vorhandene Dokument und nichts Neues. Die
 * Datei kommt erst in den Speicher, wenn sie neu ist; Prüfung und Zeile laufen unter der Sperre des Hashs, und von zwei
 * gleichzeitigen Aufnahmen derselben Datei findet die zweite die erste.
 */
export async function ingestDocumentOnce(
  environment: DocumentEnvironment,
  intake: DocumentIntake,
  scope?: DocumentVisibility,
): Promise<IntakeResult> {
  const sha256 = sha256Of(intake.bytes);
  const existing = await findExistingDocument(environment.db, sha256, scope);
  if (existing) return { existing };
  await environment.speicher.speichern(intake.bytes);
  return withActor(environment.db, intake.actor, async (tx) => {
    await keepFiles(tx, environment.speicher, [{ sha256, bytes: intake.bytes }]);
    const concurrent = await findExistingDocument(tx, sha256, scope);
    if (concurrent) return { existing: concurrent };
    return { document: await insertDocument(tx, sha256, intake) };
  });
}
