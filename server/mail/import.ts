import { and, eq, getTableColumns, sql } from "drizzle-orm";
import type { MailImport, MailView } from "../../shared/api/documents.ts";
import { type Transaction, withActor } from "../db/actor.ts";
import { mailBody } from "../db/mail-body.ts";
import { documentsTable, emailsTable, mailAttachmentLinksTable, mailAttachmentsTable } from "../db/schema.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import { findExistingDocument, ingestDocumentOnce } from "../documents/duplicates.ts";
import { detectMimeType } from "../documents/mime-type.ts";
import { hashSperren, keepFiles } from "../speicher/file-locks.ts";
import { limitAttachments } from "./attachment-limit.ts";
import { type Delivery, type Envelope, journalReportOf, recordDelivery } from "./deliveries.ts";
import { type Anhang, emlLesen, type Mail, ohneAngaben } from "./eml.ts";
import { EmptyMailError, isEmptyMail } from "./empty-mail.ts";
import { readJournaled } from "./journal-report.ts";
import { withoutForwardedBcc } from "./mail-head.ts";
import { istMbox, mboxAufteilen } from "./mbox.ts";
import { istPst } from "./pst.ts";
import { pstMailsInChild } from "./pst-process.ts";

/** Zeichen, die in Dateinamen stören, und Steuerzeichen */
// biome-ignore lint/suspicious/noControlCharactersInRegex: gerade Steuerzeichen sollen aus dem Dateinamen
const STOERT = /[\\/:*?"<>|\u0000-\u001f]+/g;

/** Dateiname für das Original: Betreff ohne Zeichen, die in Dateinamen stören */
function emlName(betreff: string): string {
  const sauber = betreff.replace(STOERT, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return `${sauber || "Mail"}.eml`;
}

export type Ergebnis = MailImport;

/** Das älteste nicht gelöschte Dokument einer Mail mit diesen Rohdaten */
async function archivedMail(db: DocumentEnvironment["db"] | Transaction, sha256: string): Promise<string | null> {
  const [found] = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .innerJoin(emailsTable, eq(emailsTable.dokumentId, documentsTable.id))
    .where(
      and(
        eq(documentsTable.sha256, sha256),
        sql`not exists (select 1 from loeschungen l where l.dokument_id = ${documentsTable.id} and l.bestaetigt_am is not null)`,
      ),
    )
    .orderBy(documentsTable.eingegangenAm, documentsTable.id)
    .limit(1);
  return found?.id ?? null;
}

/**
 * Legt einen Anhang als eigenes Dokument an; liegt er schon im Archiv, verweist die Mail darauf und es gibt true
 * zurück. Der Aufrufer hält die Sperre seines Hashs, damit ein gleichzeitiger Upload derselben Datei nicht
 * dazwischenkommt
 */
async function addAttachment(
  tx: Transaction,
  mailDokumentId: string,
  a: Anhang,
  quelle: "mail" | "api",
): Promise<boolean> {
  const vorhanden = await findExistingDocument(tx, a.sha256);
  if (vorhanden?.id) {
    await tx
      .insert(mailAttachmentLinksTable)
      .values({ mailDokumentId, dokumentId: vorhanden.id, dateiname: a.dateiname, eingebettet: a.eingebettet });
    return true;
  }
  const [anhang] = await tx
    .insert(documentsTable)
    .values({
      sha256: a.sha256,
      groesse: a.groesse,
      mimeType: detectMimeType(a.bytes, a.mimeType ?? "application/octet-stream"),
      dateiname: a.dateiname,
      quelle,
    })
    .returning({ id: documentsTable.id });
  await tx
    .insert(mailAttachmentsTable)
    .values({ mailDokumentId, anhangDokumentId: anhang!.id, eingebettet: a.eingebettet });
  return false;
}

/**
 * Nimmt eine Mail auf: die .eml unverändert als Dokument, ihre Angaben in mails, jeden Anhang als eigenes Dokument
 * mit Verweis, dazu aus dem SMTP-Journal die Zustellung mit ihrem Umschlag. Alles in einer Transaktion; die Dateien
 * liegen vorher schon unter ihrem Hash. Eine Mail mit denselben Rohdaten kommt nicht doppelt, auch nicht gleichzeitig
 * (etwa bei wiederholtem Import desselben Archivs); eine Zustellung mit neuem Umschlag kommt an das vorhandene Dokument.
 * Liegt ein Anhang schon als Dokument im Archiv (server/documents/duplicates.ts), wird er kein zweites: Die Mail verweist
 * in mail_verweise auf das vorhandene. Gelöschte Dokumente zählen dabei nicht. Lässt sich eine Mail nicht zerlegen oder
 * passen ihre Angaben nicht in die Datenbank, kommt sie trotzdem ins Archiv, mit den Angaben, die sich speichern lassen.
 * Bei einem Journalbericht von Exchange ist der Bericht das Original, Angaben und Anhänge sind die der enthaltenen Mail
 * (journal-report.ts). Von sehr vielen Anhängen bleibt ein Teil nur im Original (attachment-limit.ts). Wirft EmptyMailError bei einer leeren Mail.
 */
export async function mailAufnehmen(
  { db, speicher }: DocumentEnvironment,
  roh: Uint8Array,
  quelle: "mail" | "api",
  akteur: string,
  journal?: { envelope: Envelope; exchangeReports?: boolean },
): Promise<{ id: string; neu: boolean; anhaengeVorhanden: number }> {
  if (isEmptyMail(roh)) throw new EmptyMailError();
  const { mail: read, deliveries } = journal
    ? await readJournaled(roh, journal.envelope, journal.exchangeReports ?? false)
    : { mail: await emlLesen(roh), deliveries: [] };
  /** Unter der Sperre des Hashs: die Mail, wenn sie schon im Archiv liegt, mit der neuen Zustellung */
  const deliverToArchived = async (tx: Transaction) => {
    await hashSperren(tx, read.sha256);
    const id = await archivedMail(tx, read.sha256);
    if (id) await redeliver(tx, id, deliveries);
    return id && { id, neu: false, anhaengeVorhanden: 0 };
  };
  if (await archivedMail(db, read.sha256)) {
    const archived = await withActor(db, akteur, deliverToArchived);
    if (archived) return archived;
  }

  const { mail, notice } = await limitAttachments(db, read);
  await speicher.speichern(roh);
  for (const a of mail.anhaenge) await speicher.speichern(a.bytes);

  const insert = (m: Mail) =>
    withActor(db, akteur, async (tx) => {
      // Alle Dateien vor der ersten Zeile und in fester Reihenfolge: Sonst warten zwei Aufnahmen aufeinander, etwa eine
      // Mail und ihre Weiterleitung als Anhang
      await keepFiles(tx, speicher, [{ sha256: m.sha256, bytes: roh }, ...m.anhaenge]);
      const archived = await deliverToArchived(tx);
      if (archived) return archived;
      const added = await insertMail(tx, m, roh.byteLength, quelle);
      for (const d of deliveries) await recordDelivery(tx, added.id, d);
      return { ...added, neu: true };
    });
  return insertReadable(insert, mail, roh, notice);
}

/**
 * Eine Mail, die schon im Archiv liegt, kommt noch einmal. Was ihr Dokument ist, steht seit der ersten Aufnahme fest,
 * denn seine Angaben sind versiegelt: Ein Bericht, der damals als gewöhnliche Mail kam (ohne SMTP_JOURNALBERICHTE),
 * bleibt eine, mit seinem Text. Dazu kommt dann nur der SMTP-Umschlag, sonst wäre das Dokument halb Bericht, halb Mail
 */
async function redeliver(tx: Transaction, id: string, deliveries: Delivery[]): Promise<void> {
  const [smtp] = deliveries;
  if (!smtp) return;
  const known = (await journalReportOf(tx, id)) ?? "umschlag";
  const incoming = deliveries.at(-1)!.origin;
  if (known === incoming) {
    for (const d of deliveries) await recordDelivery(tx, id, d);
    return;
  }
  await recordDelivery(tx, id, { ...smtp, origin: known === "unlesbarer_bericht" ? known : "umschlag" });
  if (known === "umschlag")
    console.warn(
      `SMTP-Journal: Der Journalbericht ${id} liegt schon als gewöhnliche Mail im Archiv und bleibt es, mit den Empfängern in seinem Text (docs/smtp-journal.md#journalberichte)`,
    );
}

/** Legt das Dokument der Mail, ihre Angaben und ihre Anhänge an */
async function insertMail(tx: Transaction, mail: Mail, groesse: number, quelle: "mail" | "api") {
  const [original] = await tx
    .insert(documentsTable)
    .values({
      sha256: mail.sha256,
      groesse,
      mimeType: "message/rfc822",
      dateiname: emlName(mail.betreff),
      quelle,
    })
    .returning({ id: documentsTable.id });
  const id = original!.id;
  await tx.insert(emailsTable).values({
    dokumentId: id,
    messageId: mail.messageId,
    antwortAuf: mail.antwortAuf,
    verweise: mail.verweise,
    von: mail.von?.adresse ?? null,
    an: mail.an.map((p) => p.adresse),
    kopie: mail.kopie.map((p) => p.adresse),
    betreff: mail.betreff,
    gesendetAm: mail.datum ? new Date(mail.datum) : null,
    text: mail.text,
  });
  const vorhanden: boolean[] = [];
  for (const a of mail.anhaenge) vorhanden.push(await addAttachment(tx, id, a, quelle));
  return { id, anhaengeVorhanden: vorhanden.filter(Boolean).length };
}

/** Postgres lehnt die Werte selbst ab (Klasse 22: ungültiger Wert, 54: zu groß); ein neuer Versuch ändert daran nichts */
function valuesRejected(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return /^(22|54)[0-9A-Z]{3}$/.test(String(e?.cause?.code ?? e?.code));
}

/**
 * Speichert die Mail mit so vielen Angaben, wie Postgres annimmt: alle, dann ohne Text, zuletzt keine. Jeder
 * andere Fehler (Datenbank oder Speicher weg) geht an den Aufrufer, damit die Mail später noch einmal kommt.
 */
async function insertReadable<R extends { id: string; neu: boolean }>(
  insert: (mail: Mail) => Promise<R>,
  mail: Mail,
  roh: Uint8Array,
  notice: string,
): Promise<R> {
  const withoutText = { ...mail, text: notice, ungelesen: [mail.ungelesen, "Text"].filter(Boolean).join(", ") };
  for (const m of [mail, withoutText, ohneAngaben(roh, "alle Angaben, Text und Anhänge")]) {
    try {
      const result = await insert(m);
      if (result.neu && m.ungelesen)
        console.warn(`Mail ${result.id} archiviert, das Original ist vollständig. Nicht gelesen: ${m.ungelesen}`);
      return result;
    } catch (err) {
      if (!valuesRejected(err)) throw err;
    }
  }
  throw new Error("Die Mail ließ sich auch ohne ihre Angaben nicht speichern");
}

/**
 * Eine .eml, ein MBOX-Archiv oder eine Outlook-Datei: jede Mail für sich, in ihrer Reihenfolge. Endet das Lesen einer
 * Outlook-Datei vorzeitig, bleiben die Mails bis dahin archiviert, und das Ergebnis ist unvollstaendig. Leere Mails in
 * einem Archiv überspringt es und zählt sie; eine einzelne leere .eml ist ein EmptyMailError
 */
export async function importieren(
  umgebung: DocumentEnvironment,
  bytes: Uint8Array,
  akteur: string,
  dateiname: string | null = null,
  readPst = pstMailsInChild,
): Promise<Ergebnis> {
  const ergebnis: Ergebnis = { neu: [], doppelt: [], anhaengeVorhanden: 0 };
  if (istPst(bytes)) {
    // Die PST selbst ist das Original; die Mails daraus sind aus ihren Feldern gebaut (pst.ts)
    const r = await ingestDocumentOnce(umgebung, { bytes, fileName: dateiname, source: "upload", actor: akteur });
    ergebnis.pst = r.document?.id ?? r.existing?.id ?? undefined;
  }
  const unlesbar = (anzahl: number) => {
    ergebnis.nichtGelesen = (ergebnis.nichtGelesen ?? 0) + anzahl;
  };
  const aborted = (reason: string) => {
    ergebnis.unvollstaendig = true;
    console.warn(`PST ${ergebnis.pst}: Lesen abgebrochen (${reason}), die übrigen Mails stehen nur im Original`);
  };
  const archiv = istPst(bytes) || istMbox(bytes);
  const mails = istPst(bytes) ? readPst(bytes, { unlesbar, aborted }) : istMbox(bytes) ? mboxAufteilen(bytes) : [bytes];
  for await (const roh of mails) {
    if (archiv && isEmptyMail(roh)) {
      ergebnis.leer = (ergebnis.leer ?? 0) + 1;
      continue;
    }
    const { id, neu, anhaengeVorhanden } = await mailAufnehmen(umgebung, roh, "mail", akteur);
    (neu ? ergebnis.neu : ergebnis.doppelt).push(id);
    ergebnis.anhaengeVorhanden += anhaengeVorhanden;
  }
  if (ergebnis.nichtGelesen)
    console.warn(
      `PST ${ergebnis.pst}: ${ergebnis.nichtGelesen} Mails, Ordner oder Anhänge nicht übernommen, sie stehen im Original`,
    );
  return ergebnis;
}

export type MailAnsicht = MailView;

/**
 * Angaben zur Mail eines Dokuments; für einen Anhang die Mail, aus der er stammt. Nach der bestätigten Löschung bleibt
 * der Kopf als Löschnachweis, der Text ist leer (server/db/mail-body.ts)
 */
export async function mailZuDokument(db: DocumentEnvironment["db"], dokumentId: string): Promise<MailAnsicht | null> {
  const [teil] = await db
    .select({ mail: mailAttachmentsTable.mailDokumentId })
    .from(mailAttachmentsTable)
    .where(eq(mailAttachmentsTable.anhangDokumentId, dokumentId));
  const mailId = teil?.mail ?? dokumentId;
  const [m] = await db
    .select({ ...getTableColumns(emailsTable), text: sql<string | null>`${mailBody(sql`${mailId}`)}` })
    .from(emailsTable)
    .where(eq(emailsTable.dokumentId, mailId));
  if (!m) return null;
  const eigene = await db
    .select({
      dokumentId: documentsTable.id,
      dateiname: documentsTable.dateiname,
      mimeType: documentsTable.mimeType,
      eingebettet: mailAttachmentsTable.eingebettet,
    })
    .from(mailAttachmentsTable)
    .innerJoin(documentsTable, eq(documentsTable.id, mailAttachmentsTable.anhangDokumentId))
    .where(eq(mailAttachmentsTable.mailDokumentId, mailId));
  const verwiesen = await db
    .select({
      dokumentId: documentsTable.id,
      dateiname: mailAttachmentLinksTable.dateiname,
      mimeType: documentsTable.mimeType,
      eingebettet: mailAttachmentLinksTable.eingebettet,
    })
    .from(mailAttachmentLinksTable)
    .innerJoin(documentsTable, eq(documentsTable.id, mailAttachmentLinksTable.dokumentId))
    .where(eq(mailAttachmentLinksTable.mailDokumentId, mailId));
  const anhaenge = [
    ...eigene.map((a) => ({ ...a, vorhanden: false })),
    ...verwiesen.map((a) => ({ ...a, vorhanden: true })),
  ];
  // Unterhaltung: alle Mails, die eine Message-ID dieser Kette nennen oder tragen (References, In-Reply-To)
  const kette = [...new Set([m.messageId, ...m.verweise].filter((x): x is string => !!x))];
  // Ein Parameter für alle: Postgres nimmt je Abfrage höchstens 65 535, und eine Kette kann länger sein
  const ids = sql`(select array_agg(id) from json_array_elements_text(${JSON.stringify(kette)}::json) as k(id))::text[]`;
  const unterhaltung = kette.length
    ? await db.execute<{ dokument_id: string; betreff: string; von: string | null; gesendet_am: Date | null }>(sql`
        select dokument_id, betreff, von, gesendet_am from mails
         where message_id = any(${ids}) or verweise && ${ids} or antwort_auf = any(${ids})
         order by gesendet_am nulls last, dokument_id`)
    : [];
  const selbst = { dokument_id: mailId, betreff: m.betreff, von: m.von, gesendet_am: m.gesendetAm };
  return {
    messageId: m.messageId,
    von: m.von,
    an: m.an,
    kopie: m.kopie,
    journalbericht: await journalReportOf(db, dokumentId),
    betreff: m.betreff,
    gesendetAm: m.gesendetAm?.toISOString() ?? null,
    text: withoutForwardedBcc(m.text ?? ""),
    anhaenge,
    unterhaltung: (unterhaltung.length ? [...unterhaltung] : [selbst]).map((u) => ({
      dokumentId: u.dokument_id,
      betreff: u.betreff,
      von: u.von,
      gesendetAm: u.gesendet_am ? new Date(u.gesendet_am).toISOString() : null,
    })),
    ausMail: teil?.mail ?? null,
  };
}
