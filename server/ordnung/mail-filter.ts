import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { MAIL_FILTER_MAX, MAIL_FILTERS_PER_SEARCH, type MailFilter } from "../../shared/mail-search.ts";
import { containsPattern } from "../db/like.ts";

/*
 * Filter nach dem Kopf einer Mail: Von, An (mit Cc), Betreff, mit Anhang. Er trifft die Mail selbst, nicht ihre Anhänge.
 * Umschlagempfänger (mail_zustellungen, auch BCC) sind vertraulich: „An“ trifft sie nur für Zugänge, die sie auch auf
 * der Seite der Mail sehen (canSeeEnvelopes in shared/roles.ts).
 */

const Text = z.string().trim().min(1).max(MAIL_FILTER_MAX);

/** Die Angaben, wie REST und MCP sie nennen */
export const MailFilterInput = z.object({
  mailFrom: Text.optional().describe("Absender der Mail: Adresse, Domain oder ein Teil der Adresse"),
  mailTo: Text.optional().describe("Empfänger der Mail (An und Cc): Adresse, Domain oder ein Teil der Adresse"),
  mailSubject: Text.optional().describe("Teil des Betreffs der Mail"),
  mailAttachment: z.literal(true).optional().describe("Nur Mails mit Anhang; eingebettete Bilder zählen nicht"),
});

export const toMailFilter = (input: z.infer<typeof MailFilterInput>): MailFilter => ({
  from: input.mailFrom ? [input.mailFrom] : [],
  to: input.mailTo ? [input.mailTo] : [],
  subject: input.mailSubject ? [input.mailSubject] : [],
  attachment: input.mailAttachment ?? false,
});

/** Liest mailFrom, mailTo, mailSubject und mailAttachment=1 einer Anfrage; null bei leeren oder unpassenden Werten */
export function mailFilterFrom(parameters: Record<string, string[] | undefined>): MailFilter | null {
  const attachment = parameters.mailAttachment?.[0];
  const input = MailFilterInput.safeParse({
    mailFrom: parameters.mailFrom?.[0],
    mailTo: parameters.mailTo?.[0],
    mailSubject: parameters.mailSubject?.[0],
    mailAttachment: attachment === "1" ? true : attachment,
  });
  return input.success ? toMailFilter(input.data) : null;
}

/** Ohne Wiederholungen; Groß- und Kleinschreibung zählt nicht, wie beim Vergleich */
const distinct = (values: string[]) => [...new Map(values.map((v) => [v.toLowerCase(), v])).values()];

/** Beide Filter zugleich, gleiche Angaben zusammengefasst; wirft tooManyMailFilters über der Grenze */
export function combineMailFilters(a: MailFilter | undefined, b: MailFilter): MailFilter {
  const combined = {
    from: distinct([...(a?.from ?? []), ...b.from]),
    to: distinct([...(a?.to ?? []), ...b.to]),
    subject: distinct([...(a?.subject ?? []), ...b.subject]),
    attachment: (a?.attachment ?? false) || b.attachment,
  };
  const count = combined.from.length + combined.to.length + combined.subject.length + Number(combined.attachment);
  if (count > MAIL_FILTERS_PER_SEARCH)
    throw Object.assign(
      new Error(`Zu viele Angaben zu Mails: höchstens ${MAIL_FILTERS_PER_SEARCH} je Suche, Kürzel und Filter zusammen`),
      { tooManyMailFilters: true },
    );
  return combined;
}

/** Der Fehler aus combineMailFilters; REST antwortet mit 400, MCP mit einem Werkzeugfehler */
export const isTooManyMailFilters = (err: unknown): err is Error =>
  err instanceof Error && "tooManyMailFilters" in err && err.tooManyMailFilters === true;

const anyMatches = (addresses: SQL, text: string) =>
  sql`exists (select 1 from unnest(${addresses}) as recipient(address) where recipient.address ilike ${containsPattern(text)})`;

/** „An“ und Cc der Mail, mit envelopes auch die Empfänger aus dem Umschlag ihrer Zustellungen */
function recipientMatches(text: string, envelopes: boolean): SQL {
  // kopie ist NULL bei Mails, die vor dieser Spalte ins Archiv kamen
  const header = anyMatches(sql`m.an || coalesce(m.kopie, '{}')`, text);
  if (!envelopes) return header;
  return sql`(${header} or exists (select 1 from mail_zustellungen z
               where z.dokument_id = m.dokument_id and ${anyMatches(sql`z.umschlag_an`, text)}))`;
}

/** SQL-Bedingungen für das Dokument d; leer ohne Angabe. envelopes nur für Zugänge mit canSeeEnvelopes */
export function mailConditions(f: MailFilter, envelopes: boolean): SQL[] {
  const conditions = [
    ...f.from.map((text) => sql`m.von ilike ${containsPattern(text)}`),
    ...f.to.map((text) => recipientMatches(text, envelopes)),
    ...f.subject.map((text) => sql`m.betreff ilike ${containsPattern(text)}`),
    ...(f.attachment
      ? [
          sql`(exists (select 1 from mail_anhaenge ma where ma.mail_dokument_id = m.dokument_id and not ma.eingebettet)
            or exists (select 1 from mail_verweise mv where mv.mail_dokument_id = m.dokument_id and not mv.eingebettet))`,
        ]
      : []),
  ];
  return conditions.length
    ? [sql`exists (select 1 from mails m where m.dokument_id = d.id and ${sql.join(conditions, sql` and `)})`]
    : [];
}
