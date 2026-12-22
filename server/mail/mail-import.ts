import { and, eq, sql } from "drizzle-orm";
import type { MailImport, MailView } from "../../shared/api/documents.ts";
import { mitAkteur } from "../db/akteur.ts";
import { dokumente, mailAnhaenge, mails, mailVerweise } from "../db/schema.ts";
import { dateityp } from "../dokumente/dateityp.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { aufnehmenEinmal, hashSperren, vorhandenes } from "../dokumente/doppelt.ts";
import { parseEml } from "./eml.ts";
import { splitMbox } from "./mbox.ts";
import { isPst, readPstMessages } from "./pst.ts";

/** Ein MBOX-Archiv beginnt mit einer From-Zeile (RFC 4155), eine einzelne Mail nicht */
const isMbox = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "From ";

/** Zeichen, die in Dateinamen stören, und Steuerzeichen */
// biome-ignore lint/suspicious/noControlCharactersInRegex: gerade Steuerzeichen sollen aus dem Dateinamen
const UNSAFE_FILENAME_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]+/g;

/** Dateiname für das Original: Betreff ohne Zeichen, die in Dateinamen stören */
function emlName(subject: string): string {
  const sanitized = subject.replace(UNSAFE_FILENAME_CHARACTERS, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return `${sanitized || "Mail"}.eml`;
}

export type MailImportResult = MailImport;

/**
 * Nimmt eine Mail auf: die .eml unverändert als Dokument, ihre Angaben in mails, jeden Anhang als eigenes Dokument
 * mit Verweis. Alles in einer Transaktion; die Dateien liegen vorher schon unter ihrem Hash. Eine Mail mit denselben
 * Rohdaten kommt nicht doppelt (etwa bei wiederholtem Import desselben Archivs). Liegt ein Anhang schon als Dokument im
 * Archiv (server/dokumente/doppelt.ts), wird er kein zweites: Die Mail verweist in mail_verweise auf das vorhandene.
 * Gelöschte Dokumente zählen dabei nicht.
 */
export async function ingestMail(
  { db, speicher }: Umgebung,
  raw: Uint8Array,
  source: "mail" | "api",
  actor: string,
): Promise<{ id: string; created: boolean; existingAttachments: number }> {
  const mail = await parseEml(raw);
  const notDeleted = sql`not exists (select 1 from loeschungen l
    where l.dokument_id = ${dokumente.id} and l.bestaetigt_am is not null)`;
  const [existing] = await db
    .select({ id: dokumente.id })
    .from(dokumente)
    .innerJoin(mails, eq(mails.dokumentId, dokumente.id))
    .where(and(eq(dokumente.sha256, mail.sha256), notDeleted));
  if (existing) return { id: existing.id, created: false, existingAttachments: 0 };

  await speicher.speichern(raw);
  for (const a of mail.attachments) await speicher.speichern(a.bytes);

  return mitAkteur(db, actor, async (tx) => {
    const [original] = await tx
      .insert(dokumente)
      .values({
        sha256: mail.sha256,
        groesse: raw.byteLength,
        mimeType: "message/rfc822",
        dateiname: emlName(mail.subject),
        quelle: source,
      })
      .returning({ id: dokumente.id });
    await tx.insert(mails).values({
      dokumentId: original!.id,
      messageId: mail.messageId,
      antwortAuf: mail.inReplyTo,
      verweise: mail.references,
      von: mail.from?.address ?? null,
      an: mail.to.map((p) => p.address),
      betreff: mail.subject,
      gesendetAm: mail.date ? new Date(mail.date) : null,
      text: mail.text,
    });
    let existingAttachments = 0;
    for (const a of mail.attachments) {
      // Unter der Sperre des Hashs, damit ein gleichzeitiger Upload derselben Datei nicht dazwischenkommt
      await hashSperren(tx, a.sha256);
      const duplicate = await vorhandenes(tx, a.sha256);
      if (duplicate?.id) {
        await tx.insert(mailVerweise).values({
          mailDokumentId: original!.id,
          dokumentId: duplicate.id,
          dateiname: a.fileName,
          eingebettet: a.embedded,
        });
        existingAttachments++;
        continue;
      }
      const [attachment] = await tx
        .insert(dokumente)
        .values({
          sha256: a.sha256,
          groesse: a.size,
          mimeType: dateityp(a.bytes, a.mimeType ?? "application/octet-stream"),
          dateiname: a.fileName,
          quelle: source,
        })
        .returning({ id: dokumente.id });
      await tx
        .insert(mailAnhaenge)
        .values({ mailDokumentId: original!.id, anhangDokumentId: attachment!.id, eingebettet: a.embedded });
    }
    return { id: original!.id, created: true, existingAttachments };
  });
}

/** Eine .eml oder ein MBOX-Archiv: jede Mail für sich, in ihrer Reihenfolge */
export async function importMail(
  environment: Umgebung,
  bytes: Uint8Array,
  actor: string,
  fileName: string | null = null,
): Promise<MailImportResult> {
  const result: MailImportResult = { neu: [], doppelt: [], anhaengeVorhanden: 0 };
  if (isPst(bytes)) {
    // Die PST selbst ist das Original; die Mails daraus sind aus ihren Feldern gebaut (pst.ts)
    const r = await aufnehmenEinmal(environment, { bytes, dateiname: fileName, quelle: "upload", akteur: actor });
    result.pst = r.dokument?.id ?? r.vorhanden?.id ?? undefined;
  }
  const mails = isPst(bytes) ? readPstMessages(bytes) : isMbox(bytes) ? splitMbox(bytes) : [bytes];
  for (const raw of mails) {
    const { id, created, existingAttachments } = await ingestMail(environment, raw, "mail", actor);
    (created ? result.neu : result.doppelt).push(id);
    result.anhaengeVorhanden += existingAttachments;
  }
  return result;
}

export type DocumentMailView = MailView;

/** Angaben zur Mail eines Dokuments; für einen Anhang die Mail, aus der er stammt */
export async function loadDocumentMail(db: Umgebung["db"], documentId: string): Promise<DocumentMailView | null> {
  const [attachmentLink] = await db
    .select({ mail: mailAnhaenge.mailDokumentId })
    .from(mailAnhaenge)
    .where(eq(mailAnhaenge.anhangDokumentId, documentId));
  const mailId = attachmentLink?.mail ?? documentId;
  const [m] = await db.select().from(mails).where(eq(mails.dokumentId, mailId));
  if (!m) return null;
  const ownedAttachments = await db
    .select({
      dokumentId: dokumente.id,
      dateiname: dokumente.dateiname,
      mimeType: dokumente.mimeType,
      eingebettet: mailAnhaenge.eingebettet,
    })
    .from(mailAnhaenge)
    .innerJoin(dokumente, eq(dokumente.id, mailAnhaenge.anhangDokumentId))
    .where(eq(mailAnhaenge.mailDokumentId, mailId));
  const linkedAttachments = await db
    .select({
      dokumentId: dokumente.id,
      dateiname: mailVerweise.dateiname,
      mimeType: dokumente.mimeType,
      eingebettet: mailVerweise.eingebettet,
    })
    .from(mailVerweise)
    .innerJoin(dokumente, eq(dokumente.id, mailVerweise.dokumentId))
    .where(eq(mailVerweise.mailDokumentId, mailId));
  const attachments = [
    ...ownedAttachments.map((a) => ({ ...a, vorhanden: false })),
    ...linkedAttachments.map((a) => ({ ...a, vorhanden: true })),
  ];
  // Unterhaltung: alle Mails, die eine Message-ID dieser Kette nennen oder tragen (References, In-Reply-To)
  const threadIds = [...new Set([m.messageId, ...m.verweise].filter((x): x is string => !!x))];
  const ids = sql`array[${sql.join(
    threadIds.map((k) => sql`${k}`),
    sql`, `,
  )}]::text[]`;
  const thread = threadIds.length
    ? await db.execute<{ dokument_id: string; betreff: string; von: string | null; gesendet_am: Date | null }>(sql`
        select dokument_id, betreff, von, gesendet_am from mails
         where message_id = any(${ids}) or verweise && ${ids} or antwort_auf = any(${ids})
         order by gesendet_am nulls last, dokument_id`)
    : [];
  const currentMail = { dokument_id: mailId, betreff: m.betreff, von: m.von, gesendet_am: m.gesendetAm };
  return {
    messageId: m.messageId,
    von: m.von,
    an: m.an,
    betreff: m.betreff,
    gesendetAm: m.gesendetAm?.toISOString() ?? null,
    text: m.text,
    anhaenge: attachments,
    unterhaltung: (thread.length ? [...thread] : [currentMail]).map((u) => ({
      dokumentId: u.dokument_id,
      betreff: u.betreff,
      von: u.von,
      gesendetAm: u.gesendet_am ? new Date(u.gesendet_am).toISOString() : null,
    })),
    ausMail: attachmentLink?.mail ?? null,
  };
}
