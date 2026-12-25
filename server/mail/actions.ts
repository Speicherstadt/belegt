import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { MailboxActionLog } from "../../shared/api/operations.ts";
import { canWriteToMailbox } from "../../shared/mailbox-kinds.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumente, postfachAktionen, postfachMails, quellen } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { type AbrufOptionen, type Oeffnen, type Ordner, quellenAkteur, zugangZu } from "./abruf.ts";
import { jmapOrdner } from "./jmap.ts";

/*
 * Aktionen im Postfach nach dem Abholen, je Quelle eine: keine (Vorgabe), als gelesen markieren, markieren
 * (Flag/Stern), in einen Ordner verschieben, löschen. Vorbild ist Paperless-ngx (src/paperless_mail/mail.py: MarkRead-,
 * Flag-, Move- und DeleteMailAction, ausgeführt erst nach der Aufnahme). Hier: Einstellen, Vormerken beim Abruf, Ordner
 * und Protokoll; ausgeführt wird in run-actions.ts.
 */

export const MAILBOX_ACTIONS = ["keine", "gelesen", "markieren", "verschieben", "loeschen"] as const;
export type MailboxAction = (typeof MAILBOX_ACTIONS)[number];

export const MailboxActionInput = z
  .object({
    aktion: z.enum(MAILBOX_ACTIONS),
    /** Zielordner für verschieben: bei IMAP der volle Pfad, bei JMAP die Mailbox-ID (aus listMailboxFolders) */
    ziel: z.string().trim().min(1).max(200).nullable().default(null),
    /** Löschen frühestens so viele Stunden nach der Archivierung (1 bis 90 Tage) */
    warteStunden: z.number().int().min(1).max(2160).default(24),
    /** Löschen erst, wenn die Datei im S3-Bucket bis zum Fristende gesperrt ist */
    nachSperre: z.boolean().default(false),
    /** Ausdrückliche Bestätigung des Inhabers; ohne sie wird Löschen abgelehnt */
    loeschenBestaetigt: z.boolean().default(false),
  })
  .refine((input) => input.aktion !== "verschieben" || input.ziel, { message: "Zielordner fehlt", path: ["ziel"] })
  .refine((input) => input.aktion !== "loeschen" || input.loeschenBestaetigt, {
    message: "Löschen im Postfach muss ausdrücklich bestätigt werden",
    path: ["loeschenBestaetigt"],
  });

/** Stellt die Aktion einer Quelle ein; die Bestätigung des Löschens hält fest, wer und wann (Audit-Log über quellen) */
export async function setMailboxAction(
  db: Datenbank,
  sourceId: string,
  input: z.infer<typeof MailboxActionInput>,
  actor: string,
  /** Der Zielordner aus listMailboxFolders, beim Verschieben */
  target: Ordner | null = null,
) {
  // Verschieben in einen Papierkorb gilt wie Löschen (trash-folders.ts)
  const isTrash = input.aktion === "verschieben" && Boolean(target?.papierkorb);
  const requiresDeletionConfirmation = input.aktion === "loeschen" || isTrash;
  const [q] = await mitAkteur(db, actor, (tx) =>
    tx
      .update(quellen)
      .set({
        aktion: input.aktion,
        aktionZiel: input.aktion === "verschieben" ? input.ziel : null,
        aktionZielPfad: input.aktion === "verschieben" ? (target?.pfad ?? input.ziel) : null,
        aktionZielPapierkorb: isTrash,
        loeschenWarteStunden: input.warteStunden,
        loeschenNachSperre: requiresDeletionConfirmation && input.nachSperre,
        loeschenBestaetigtVon: requiresDeletionConfirmation ? actor : null,
        loeschenBestaetigtAm: requiresDeletionConfirmation ? new Date() : null,
      })
      .where(eq(quellen.id, sourceId))
      .returning({ id: quellen.id }),
  );
  return q ?? null;
}

/** Wo die Mail im Postfach liegt: IMAP über Ordner, UIDVALIDITY und UID, JMAP über die Email-ID */
export type MailboxMessageAddress = { folder: string } & ({ uidValidity: number; uid: number } | { jmapId: string });

/**
 * Merkt eine Mail für die Aktion vor, innerhalb der Transaktion des Aufrufers (der den Akteur setzt). Aufgerufen erst,
 * wenn die Aufnahme festgeschrieben ist; ein Trigger prüft
 * zusätzlich, dass das Dokument als Mail mit diesem Hash im Archiv liegt. Eine schon vorgemerkte Mail bleibt, wie sie
 * ist (zweiter Abruf, neuer Abruf nach UIDVALIDITY-Wechsel mit derselben UID).
 */
export async function queueMailboxAction(
  tx: Tx,
  m: { sourceId: string; documentId: string; raw: Uint8Array } & MailboxMessageAddress,
) {
  const [d] = await tx
    .select({ eingegangenAm: dokumente.eingegangenAm })
    .from(dokumente)
    .where(eq(dokumente.id, m.documentId));
  if (!d) throw new Error("Mail nicht im Archiv");
  await tx
    .insert(postfachMails)
    .values({
      quelleId: m.sourceId,
      dokumentId: m.documentId,
      sha256: sha256Of(m.raw),
      ordner: m.folder,
      ...("jmapId" in m ? { jmapId: m.jmapId } : { uidValidity: m.uidValidity, uid: m.uid }),
      // Ein doppeltes Dokument lag schon vorher im Archiv; die Wartezeit zählt ab dem ersten Eingang
      archiviertAm: d.eingegangenAm,
    })
    .onConflictDoNothing();
}

/** Wo Belegt nur Leserechte hat, gibt es keine Aktion (canWriteToMailbox) */
export async function isReadOnlySource(db: Datenbank, sourceId: string): Promise<boolean> {
  const [q] = await db.select({ art: quellen.art }).from(quellen).where(eq(quellen.id, sourceId));
  return !!q && !canWriteToMailbox(q);
}

/** Ordner des Kontos für die Wahl des Zielordners; wirft, wenn das Postfach nicht erreichbar ist */
export async function listMailboxFolders(
  { db }: Umgebung,
  key: Buffer,
  sourceId: string,
  openMailbox: Oeffnen,
  options: AbrufOptionen = {},
): Promise<Ordner[] | null> {
  const [q] = await db.select().from(quellen).where(eq(quellen.id, sourceId));
  if (!q) return null;
  const connection = await zugangZu(db, key, q, quellenAkteur(q), options);
  if (q.art === "jmap") return jmapOrdner(connection, options.abfragen);
  const mailbox = await openMailbox(connection);
  try {
    if (!mailbox.ordner) throw new Error("Das Postfach nennt keine Ordner");
    return await mailbox.ordner();
  } finally {
    await mailbox.schliessen().catch(() => {});
  }
}

/** Stand der Warteschlange und die letzten Einträge im Protokoll einer Quelle */
export async function loadMailboxActionLog(
  db: Datenbank,
  sourceId: string,
  limit = 50,
): Promise<Omit<MailboxActionLog, "objektsperre">> {
  const counts = await db
    .select({ status: postfachMails.status, anzahl: sql<number>`count(*)::int` })
    .from(postfachMails)
    .where(eq(postfachMails.quelleId, sourceId))
    .groupBy(postfachMails.status);
  const statusCounts = { offen: 0, erledigt: 0, entfallen: 0, fehlgeschlagen: 0 };
  for (const z of counts) statusCounts[z.status] = z.anzahl;
  const entries = await db
    .select({
      id: postfachAktionen.id,
      dokumentId: postfachAktionen.dokumentId,
      aktion: postfachAktionen.aktion,
      ziel: postfachAktionen.ziel,
      ordner: postfachAktionen.ordner,
      uidValidity: postfachAktionen.uidValidity,
      uid: postfachAktionen.uid,
      jmapId: postfachAktionen.jmapId,
      ergebnis: postfachAktionen.ergebnis,
      meldung: postfachAktionen.meldung,
      zeit: postfachAktionen.zeit,
    })
    .from(postfachAktionen)
    .where(eq(postfachAktionen.quelleId, sourceId))
    .orderBy(desc(postfachAktionen.zeit), desc(postfachAktionen.id))
    .limit(limit);
  return { stand: statusCounts, eintraege: entries };
}
