import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import type postgres from "postgres";

/**
 * Eine Mail wie vor drizzle/0075_mailtext_getrennt.sql: Ihr Text steht in der versiegelten Zeile, also auch in Siegel und
 * Audit-Log. Neu nimmt Postgres so eine Zeile nicht mehr an, deshalb fehlt die Regel für diese eine Transaktion.
 */
export async function addLegacyMail(
  { sql, speicher }: { sql: postgres.Sql; speicher: Dateispeicher },
  { betreff, text, von = "a@x.org", an = ["b@x.org"] }: { betreff: string; text: string; von?: string; an?: string[] },
): Promise<string> {
  const raw = Buffer.from(`From: ${von}\r\nTo: ${an.join(", ")}\r\nSubject: ${betreff}\r\n\r\n${text}\r\n`);
  const sha256 = await speicher.speichern(raw);
  return sql.begin(async (tx) => {
    await tx`select set_config('belegt.actor', 'test', true)`;
    await tx`alter table mails drop constraint mails_text_getrennt`;
    const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
      values (${sha256}, ${raw.byteLength}, 'message/rfc822', ${`${betreff}.eml`}, 'mail') returning id`;
    await tx`insert into mails (dokument_id, verweise, von, an, betreff, text)
      values (${d!.id}, '{}', ${von}, ${an}, ${betreff}, ${text})`;
    await tx`alter table mails add constraint mails_text_getrennt check (text is null) not valid`;
    return d!.id as string;
  });
}
