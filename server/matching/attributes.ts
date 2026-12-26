import { type SQL, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { mailBody } from "../db/mail-body.ts";
import { LESBAR } from "../inhalt/inhalt.ts";
import { nichtGeloescht } from "../loeschung/loeschung.ts";

/*
 * Der Text, gegen den Zuordnungsregeln prüfen und aus dem der Klassifikator lernt: Dateiname, Kopf und Text der Mail
 * (bei einem Anhang Absender und Betreff seiner Mail) und der gelesene Inhalt. Nicht die Einordnung, Tags oder Namen
 * aus der Ordnung: Sonst lernte der Klassifikator die Antwort mit, die ein neues Dokument noch nicht hat.
 */

/** Längster Inhalt je Dokument, den Regeln und Klassifikator lesen; Paperless-ngx kürzt ähnlich (suggestion_content) */
const MAX_CONTENT = 50_000;

/** SQL für den Text eines Dokuments d */
export const attributeText: SQL = sql`concat_ws(E'\\n', d.dateiname, m.von, m.betreff, ${mailBody(sql`d.id`)}, pm.von, pm.betreff,
                                         left(i.text, ${MAX_CONTENT}))`;

/** Joins für attributeText */
export const attributeJoins: SQL = sql`
  left join mails m on m.dokument_id = d.id
  left join lateral (select x.von, x.betreff from mail_anhaenge a join mails x on x.dokument_id = a.mail_dokument_id
                      where a.anhang_dokument_id = d.id limit 1) pm on true
  left join inhalte i on i.dokument_id = d.id`;

/** Der Text eines Dokuments; null, wenn es das Dokument nicht gibt oder es gelöscht ist */
export async function textFor(db: Datenbank, documentId: string): Promise<string | null> {
  const [z] = await db.execute<{ text: string }>(
    sql`select ${attributeText} as text from dokumente d ${attributeJoins} where d.id = ${documentId} and ${nichtGeloescht}`,
  );
  return z ? z.text : null;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const sqlList = (values: string[]) =>
  sql`array[${sql.join(
    values.map((w) => sql`${w}`),
    sql`, `,
  )}]::text[]`;

/**
 * SQL-Bedingung: Der Text eines Dokuments d ist gelesen, oder es gibt keinen, den der Worker liest (wie bei den
 * Workflows). Bilder warten nur mit Texterkennung.
 */
export const textReady = (ocr: boolean): SQL =>
  sql`(not (d.mime_type = any(${sqlList(LESBAR)}) or (${ocr} and d.mime_type = any(${sqlList(IMAGE_TYPES)})))
       or exists (select 1 from inhalte ib where ib.dokument_id = d.id))`;
