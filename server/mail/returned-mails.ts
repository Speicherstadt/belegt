import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Datenbank } from "../db/client.ts";
import { mails } from "../db/schema.ts";
import { returnedMails } from "../db/schema-mail.ts";
import type { MailboxMessageAddress } from "./actions.ts";
import { emlLesen } from "./eml.ts";

/* Zurückgelegte Mails wiedererkennen (return-mail.ts), für Abruf und Aktionen nach dem Abholen */

/** Ging dieses Dokument schon einmal in ein Postfach zurück, auch nur versucht? Dann rührt es keine Aktion mehr an */
export async function wasReturned(db: Datenbank, dokumentId: string): Promise<boolean> {
  const found = await db
    .select({ id: returnedMails.id })
    .from(returnedMails)
    .where(eq(returnedMails.dokumentId, dokumentId))
    .limit(1);
  return found.length > 0;
}

/**
 * Dasselbe Postfach: gleicher Server und Benutzer, oder dieselbe Mailadresse als Benutzer, etwa einmal über IMAP und einmal
 * über JMAP. table ist quellen oder returnedMails
 */
export const sameMailbox = (
  table: { host: AnyPgColumn; benutzer: AnyPgColumn },
  mailbox: { host: string; benutzer: string },
) =>
  or(
    and(eq(table.host, mailbox.host), eq(table.benutzer, mailbox.benutzer)),
    mailbox.benutzer.includes("@") ? eq(sql`lower(${table.benutzer})`, mailbox.benutzer.toLowerCase()) : undefined,
  );

/**
 * Könnte es die Mail eines Versuchs sein, von dem Belegt nicht sicher weiß, wie das Postfach sie gespeichert hat? Etwa
 * nach einem Absturz vor dem Protokoll oder während des Speicherns: gleiche Message-ID, gleicher Betreff und Datum
 */
async function mayBeReturned(db: Datenbank, mailbox: { host: string; benutzer: string }, raw: Uint8Array) {
  const unclear = await db
    .select({ messageId: mails.messageId, subject: mails.betreff, sentAt: mails.gesendetAm })
    .from(returnedMails)
    .innerJoin(mails, eq(mails.dokumentId, returnedMails.dokumentId))
    .where(and(sameMailbox(returnedMails, mailbox), isNull(returnedMails.sha256Postfach)));
  if (!unclear.length) return false;
  const mail = await emlLesen(raw);
  const sentAt = mail.datum ? new Date(mail.datum).getTime() : null;
  return unclear.some(
    (u) => u.messageId === mail.messageId && u.subject === mail.betreff && (u.sentAt?.getTime() ?? null) === sentAt,
  );
}

/**
 * Erkennt eine abgeholte Mail als zurückgelegt. Archivieren darf darunter nie ausfallen: archived ist nur true, wenn ihre
 * Rohdaten die einer zurückgelegten Mail sind, wie Belegt sie abgelegt oder geprüft zurückgelesen hat, und das Dokument
 * noch im Archiv ist. Alles andere, auch dieselbe Adresse, sagt nur, dass sie es sein könnte: Dann nimmt der Abruf sie auf,
 * und eine Aktion bekommt sie nicht
 */
export async function returnedMail(
  db: Datenbank,
  mailbox: { host: string; benutzer: string },
  raw: Uint8Array,
  address: MailboxMessageAddress,
): Promise<{ archived: boolean } | null> {
  const sha256 = sha256Of(raw);
  // Mit Tabellenname: In einer Auswahl aus einer Tabelle schreibt Drizzle die Spalte ohne ihn, und l hat dieselbe
  const archived = sql<boolean>`not exists (select 1 from loeschungen l
    where l.dokument_id = zurueckgelegte_mails.dokument_id and l.bestaetigt_am is not null)`;
  const [same] = await db
    .select({ archived })
    .from(returnedMails)
    .where(or(eq(returnedMails.sha256, sha256), eq(returnedMails.sha256Postfach, sha256)))
    .orderBy(desc(archived))
    .limit(1);
  if (same) return same;
  const atAddress =
    "jmapId" in address
      ? eq(returnedMails.jmapId, address.jmapId)
      : and(
          eq(returnedMails.uid, address.uid),
          eq(returnedMails.uidValidity, address.uidValidity),
          eq(returnedMails.ordner, address.folder),
        );
  const [there] = await db
    .select({ id: returnedMails.id })
    .from(returnedMails)
    .where(and(eq(returnedMails.host, mailbox.host), eq(returnedMails.benutzer, mailbox.benutzer), atAddress))
    .limit(1);
  return there || (await mayBeReturned(db, mailbox, raw)) ? { archived: false } : null;
}
