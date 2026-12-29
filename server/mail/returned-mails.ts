import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Database } from "../db/client.ts";
import { emailsTable } from "../db/schema.ts";
import { returnedMails } from "../db/schema-mail.ts";
import type { MailboxMessageAddress } from "./actions.ts";
import { parseEml } from "./eml.ts";

/* Zurückgelegte Mails wiedererkennen (return-mail.ts), für Abruf und Aktionen nach dem Abholen */

/** Ging dieses Dokument schon einmal in ein Postfach zurück, auch nur versucht? Dann rührt es keine Aktion mehr an */
export async function wasReturned(db: Database, dokumentId: string): Promise<boolean> {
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

interface MailTraits {
  messageId: string | null;
  subject: string;
  sender: string | null;
  sentAt: number | null;
}

/**
 * Könnten es zwei Fassungen derselben Mail sein? Weit gefasst, denn davon hängt nur die Aktion ab, nie das Archivieren: Ein
 * Mailserver ergänzt etwa eine fehlende Message-ID, ersetzt sie oder ändert den Betreff
 */
function mayBeSame(a: MailTraits, b: MailTraits): boolean {
  if (a.messageId && a.messageId === b.messageId) return true;
  const sameSubject = a.subject === b.subject;
  const sameSender = a.sender === b.sender;
  if (a.sentAt !== null && b.sentAt !== null)
    return a.sentAt === b.sentAt && (sameSubject || (a.sender !== null && sameSender));
  // Ohne den Absender hielte eine Mail ohne Betreff jede andere ohne Betreff im Postfach fest
  return sameSubject && sameSender && !(a.messageId && b.messageId);
}

/** Könnte es eine Mail sein, die Belegt in dieses Postfach zurückgelegt hat, auch nur versucht? */
async function mayBeReturned(db: Database, mailbox: { host: string; benutzer: string }, raw: Uint8Array) {
  const attempts = await db
    .select({
      messageId: emailsTable.messageId,
      subject: emailsTable.betreff,
      sender: emailsTable.von,
      sentAt: emailsTable.gesendetAm,
    })
    .from(returnedMails)
    .innerJoin(emailsTable, eq(emailsTable.dokumentId, returnedMails.dokumentId))
    .where(sameMailbox(returnedMails, mailbox));
  if (!attempts.length) return false;
  const { messageId, subject: betreff, from: von, date: datum } = await parseEml(raw);
  const mail = {
    messageId,
    subject: betreff,
    sender: von?.address ?? null,
    sentAt: datum ? new Date(datum).getTime() : null,
  };
  return attempts.some((a) => mayBeSame({ ...a, sentAt: a.sentAt?.getTime() ?? null }, mail));
}

/**
 * Erkennt eine abgeholte Mail als zurückgelegt. Archivieren darf darunter nie ausfallen: archived ist nur true, wenn ihre
 * Rohdaten die einer zurückgelegten Mail sind, wie Belegt sie abgelegt oder geprüft zurückgelesen hat, und das Dokument
 * noch im Archiv ist. Alles andere, auch dieselbe Adresse, sagt nur, dass sie es sein könnte: Dann nimmt der Abruf sie auf,
 * und eine Aktion bekommt sie nicht
 */
export async function returnedMail(
  db: Database,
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
