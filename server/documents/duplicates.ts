import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Document, ExistingDocument } from "../../shared/api/documents.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { type Sicht, sichtBedingung } from "../zugang/sicht.ts";
import { type DocumentEnvironment, type DocumentIntake, insertDocument } from "./documents.ts";

/*
 * Doppelte Dateien (docs/eingang.md#doppelte-dateien): Dieselbe Datei (SHA-256 des Originals) kommt nur einmal ins
 * Archiv, gleich ob hochgeladen, aus dem Eingangsordner, über die Schnittstelle oder als Anhang einer Mail. Gelöschte
 * Dokumente (Löschung bestätigt) zählen nicht. Abgeleitete Dokumente und Importe prüfen selbst (server/seiten/,
 * server/paperless/).
 */

export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Sperre je Hash bis zum Ende der Transaktion: Zwei gleichzeitige Aufnahmen derselben Datei prüfen nacheinander, die
 * zweite findet die erste
 */
export async function lockDocumentHash(tx: Tx, sha256: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`belegt_datei:${sha256}`}, 0))`);
}

/**
 * Das älteste nicht gelöschte Dokument mit diesem Original, null ohne. Mit eingeschränkter Sicht das älteste, das der
 * Zugang sieht; sieht er keins, nur dass es eins gibt, ohne ID und Archivnummer.
 */
export async function findExistingDocument(
  db: Datenbank | Tx,
  sha256: string,
  scope?: Sicht,
): Promise<ExistingDocument | null> {
  const [z] = await db.execute<{ id: string; asn: string; sichtbar: boolean }>(sql`
    select d.id, a.nummer as asn, ${sichtBedingung("d.id", scope)} as sichtbar
      from dokumente d join archivnummern a on a.dokument_id = d.id
     where d.sha256 = ${sha256}
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by 3 desc, d.eingegangen_am, d.id limit 1`);
  if (!z) return null;
  return z.sichtbar ? { id: z.id, asn: Number(z.asn) } : { id: null, asn: null };
}

export type IntakeResult =
  | { document: Document; existing?: undefined }
  | { document?: undefined; existing: ExistingDocument };

/**
 * Nimmt ein Original auf, wenn es noch nicht im Archiv liegt; sonst das vorhandene Dokument und nichts Neues. Die
 * Datei kommt erst in den Speicher, wenn sie neu ist; Prüfung und Zeile laufen unter der Sperre des Hashs.
 */
export async function ingestDocumentOnce(
  environment: DocumentEnvironment,
  intake: DocumentIntake,
  scope?: Sicht,
): Promise<IntakeResult> {
  const sha256 = sha256Of(intake.bytes);
  const existing = await findExistingDocument(environment.db, sha256, scope);
  if (existing) return { existing: existing };
  await environment.speicher.speichern(intake.bytes);
  return mitAkteur(environment.db, intake.actor, async (tx) => {
    await lockDocumentHash(tx, sha256);
    const concurrent = await findExistingDocument(tx, sha256, scope);
    if (concurrent) return { existing: concurrent };
    return { document: await insertDocument(tx, sha256, intake) };
  });
}
