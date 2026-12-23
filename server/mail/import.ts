import { and, eq, sql } from "drizzle-orm";
import type { MailImport, MailView } from "../../shared/api/documents.ts";
import { withActor } from "../db/actor.ts";
import { documentsTable, emailsTable, mailAttachmentsTable, mailVerweise } from "../db/schema.ts";
import { dateityp } from "../dokumente/dateityp.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { aufnehmenEinmal, hashSperren, vorhandenes } from "../dokumente/doppelt.ts";
import { emlLesen } from "./eml.ts";
import { mboxAufteilen } from "./mbox.ts";
import { istPst, pstMails } from "./pst.ts";

/** Ein MBOX-Archiv beginnt mit einer From-Zeile (RFC 4155), eine einzelne Mail nicht */
const istMbox = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "From ";

/** Zeichen, die in Dateinamen stören, und Steuerzeichen */
// biome-ignore lint/suspicious/noControlCharactersInRegex: gerade Steuerzeichen sollen aus dem Dateinamen
const STOERT = /[\\/:*?"<>|\u0000-\u001f]+/g;

/** Dateiname für das Original: Betreff ohne Zeichen, die in Dateinamen stören */
function emlName(betreff: string): string {
  const sauber = betreff.replace(STOERT, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return `${sauber || "Mail"}.eml`;
}

export type Ergebnis = MailImport;

/**
 * Nimmt eine Mail auf: die .eml unverändert als Dokument, ihre Angaben in mails, jeden Anhang als eigenes Dokument
 * mit Verweis. Alles in einer Transaktion; die Dateien liegen vorher schon unter ihrem Hash. Eine Mail mit denselben
 * Rohdaten kommt nicht doppelt (etwa bei wiederholtem Import desselben Archivs). Liegt ein Anhang schon als Dokument im
 * Archiv (server/dokumente/doppelt.ts), wird er kein zweites: Die Mail verweist in mail_verweise auf das vorhandene.
 * Gelöschte Dokumente zählen dabei nicht.
 */
export async function mailAufnehmen(
  { db, speicher }: Umgebung,
  roh: Uint8Array,
  quelle: "mail" | "api",
  akteur: string,
): Promise<{ id: string; neu: boolean; anhaengeVorhanden: number }> {
  const mail = await emlLesen(roh);
  const nichtGeloescht = sql`not exists (select 1 from loeschungen l
    where l.dokument_id = ${documentsTable.id} and l.bestaetigt_am is not null)`;
  const [schon] = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .innerJoin(emailsTable, eq(emailsTable.dokumentId, documentsTable.id))
    .where(and(eq(documentsTable.sha256, mail.sha256), nichtGeloescht));
  if (schon) return { id: schon.id, neu: false, anhaengeVorhanden: 0 };

  await speicher.speichern(roh);
  for (const a of mail.anhaenge) await speicher.speichern(a.bytes);

  return withActor(db, akteur, async (tx) => {
    const [original] = await tx
      .insert(documentsTable)
      .values({
        sha256: mail.sha256,
        groesse: roh.byteLength,
        mimeType: "message/rfc822",
        dateiname: emlName(mail.betreff),
        quelle,
      })
      .returning({ id: documentsTable.id });
    await tx.insert(emailsTable).values({
      dokumentId: original!.id,
      messageId: mail.messageId,
      antwortAuf: mail.antwortAuf,
      verweise: mail.verweise,
      von: mail.von?.adresse ?? null,
      an: mail.an.map((p) => p.adresse),
      betreff: mail.betreff,
      gesendetAm: mail.datum ? new Date(mail.datum) : null,
      text: mail.text,
    });
    let anhaengeVorhanden = 0;
    for (const a of mail.anhaenge) {
      // Unter der Sperre des Hashs, damit ein gleichzeitiger Upload derselben Datei nicht dazwischenkommt
      await hashSperren(tx, a.sha256);
      const vorhanden = await vorhandenes(tx, a.sha256);
      if (vorhanden?.id) {
        await tx.insert(mailVerweise).values({
          mailDokumentId: original!.id,
          dokumentId: vorhanden.id,
          dateiname: a.dateiname,
          eingebettet: a.eingebettet,
        });
        anhaengeVorhanden++;
        continue;
      }
      const [anhang] = await tx
        .insert(documentsTable)
        .values({
          sha256: a.sha256,
          groesse: a.groesse,
          mimeType: dateityp(a.bytes, a.mimeType ?? "application/octet-stream"),
          dateiname: a.dateiname,
          quelle,
        })
        .returning({ id: documentsTable.id });
      await tx
        .insert(mailAttachmentsTable)
        .values({ mailDokumentId: original!.id, anhangDokumentId: anhang!.id, eingebettet: a.eingebettet });
    }
    return { id: original!.id, neu: true, anhaengeVorhanden };
  });
}

/** Eine .eml oder ein MBOX-Archiv: jede Mail für sich, in ihrer Reihenfolge */
export async function importieren(
  umgebung: Umgebung,
  bytes: Uint8Array,
  akteur: string,
  dateiname: string | null = null,
): Promise<Ergebnis> {
  const ergebnis: Ergebnis = { neu: [], doppelt: [], anhaengeVorhanden: 0 };
  if (istPst(bytes)) {
    // Die PST selbst ist das Original; die Mails daraus sind aus ihren Feldern gebaut (pst.ts)
    const r = await aufnehmenEinmal(umgebung, { bytes, dateiname, quelle: "upload", akteur });
    ergebnis.pst = r.dokument?.id ?? r.vorhanden?.id ?? undefined;
  }
  const mails = istPst(bytes) ? pstMails(bytes) : istMbox(bytes) ? mboxAufteilen(bytes) : [bytes];
  for (const roh of mails) {
    const { id, neu, anhaengeVorhanden } = await mailAufnehmen(umgebung, roh, "mail", akteur);
    (neu ? ergebnis.neu : ergebnis.doppelt).push(id);
    ergebnis.anhaengeVorhanden += anhaengeVorhanden;
  }
  return ergebnis;
}

export type MailAnsicht = MailView;

/** Angaben zur Mail eines Dokuments; für einen Anhang die Mail, aus der er stammt */
export async function mailZuDokument(db: Umgebung["db"], dokumentId: string): Promise<MailAnsicht | null> {
  const [teil] = await db
    .select({ mail: mailAttachmentsTable.mailDokumentId })
    .from(mailAttachmentsTable)
    .where(eq(mailAttachmentsTable.anhangDokumentId, dokumentId));
  const mailId = teil?.mail ?? dokumentId;
  const [m] = await db.select().from(emailsTable).where(eq(emailsTable.dokumentId, mailId));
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
      dateiname: mailVerweise.dateiname,
      mimeType: documentsTable.mimeType,
      eingebettet: mailVerweise.eingebettet,
    })
    .from(mailVerweise)
    .innerJoin(documentsTable, eq(documentsTable.id, mailVerweise.dokumentId))
    .where(eq(mailVerweise.mailDokumentId, mailId));
  const anhaenge = [
    ...eigene.map((a) => ({ ...a, vorhanden: false })),
    ...verwiesen.map((a) => ({ ...a, vorhanden: true })),
  ];
  // Unterhaltung: alle Mails, die eine Message-ID dieser Kette nennen oder tragen (References, In-Reply-To)
  const kette = [...new Set([m.messageId, ...m.verweise].filter((x): x is string => !!x))];
  const ids = sql`array[${sql.join(
    kette.map((k) => sql`${k}`),
    sql`, `,
  )}]::text[]`;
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
    betreff: m.betreff,
    gesendetAm: m.gesendetAm?.toISOString() ?? null,
    text: m.text,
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
