import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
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
 * Könnte es die Mail eines Versuchs sein, von dem Belegt nicht weiß, wie das Postfach sie gespeichert hat? Etwa nach
 * einem Absturz vor dem Protokoll, wenn Exchange sie umgeschrieben hat: gleiche Message-ID, gleicher Betreff und Datum.
 * Sicher ist das nicht, auch die Kopie in „Gesendet“ sieht so aus: archivieren ja, Aktionen nein
 */
async function mayBeReturned(db: Datenbank, mailbox: { host: string; benutzer: string }, raw: Uint8Array) {
  const unclear = await db
    .select({ messageId: mails.messageId, subject: mails.betreff, sentAt: mails.gesendetAm })
    .from(returnedMails)
    .innerJoin(mails, eq(mails.dokumentId, returnedMails.dokumentId))
    .where(
      and(
        eq(returnedMails.host, mailbox.host),
        eq(returnedMails.benutzer, mailbox.benutzer),
        isNull(returnedMails.sha256Postfach),
        ne(returnedMails.ergebnis, "vorhanden"),
      ),
    );
  if (!unclear.length) return false;
  const mail = await emlLesen(raw);
  const sentAt = mail.datum ? new Date(mail.datum).getTime() : null;
  return unclear.some(
    (u) => u.messageId === mail.messageId && u.subject === mail.betreff && (u.sentAt?.getTime() ?? null) === sentAt,
  );
}

/**
 * Erkennt eine abgeholte Mail als zurückgelegt: an ihren Rohdaten, wie Belegt sie abgelegt hat oder das Postfach sie
 * danach geliefert hat, gleich in welchem Ordner; sonst an ihrer Adresse. archived: Die Mail ist sicher
 * noch im Archiv; bei false muss der Abruf sie aufnehmen, eine Aktion bekommt sie in keinem Fall
 */
export async function returnedMail(
  db: Datenbank,
  mailbox: { host: string; benutzer: string },
  raw: Uint8Array,
  address: MailboxMessageAddress,
): Promise<{ archived: boolean } | null> {
  const sha256 = sha256Of(raw);
  const atAddress =
    "jmapId" in address
      ? eq(returnedMails.jmapId, address.jmapId)
      : and(
          eq(returnedMails.uid, address.uid),
          eq(returnedMails.uidValidity, address.uidValidity),
          eq(returnedMails.ordner, address.folder),
        );
  // Mit Tabellenname: In einer Auswahl aus einer Tabelle schreibt Drizzle die Spalte ohne ihn, und l hat dieselbe
  const archived = sql<boolean>`not exists (select 1 from loeschungen l
    where l.dokument_id = zurueckgelegte_mails.dokument_id and l.bestaetigt_am is not null)`;
  const [found] = await db
    .select({ archived })
    .from(returnedMails)
    .where(
      or(
        eq(returnedMails.sha256, sha256),
        eq(returnedMails.sha256Postfach, sha256),
        and(eq(returnedMails.host, mailbox.host), eq(returnedMails.benutzer, mailbox.benutzer), atAddress),
      ),
    )
    .orderBy(desc(archived))
    .limit(1);
  if (found) return found;
  return (await mayBeReturned(db, mailbox, raw)) ? { archived: false } : null;
}
