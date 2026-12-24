import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, or, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { returnedMails } from "../db/schema-mail.ts";
import type { MailboxMessageAddress } from "./actions.ts";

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
 * Erkennt eine abgeholte Mail als zurückgelegt: an ihren Rohdaten, wie Belegt sie abgelegt hat oder das Postfach sie
 * danach geliefert hat, gleich in welchem Ordner; sonst an ihrer Adresse. archived: Das Dokument ist noch im Archiv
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
  return found ?? null;
}
