import type { BeschriebeneTabelle } from "@speicherstadt/gobd-kern/beschreibung";
import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import type { ExportDateRange } from "./z3.ts";
import { columnNames, csvHeader, csvLines } from "./z3-csv.ts";
import { ORGANIZATION_AUDIT_TABLES } from "./z3-organization.ts";

/*
 * Das Audit-Log im Datenträger. Es enthält den vollen Text der Mails aus der Zeit vor mail_texts und kann sehr groß
 * sein: Welche Einträge hineinkommen und welche Dokumente sie wiedergeben, steht vorher fest (selectAuditLog); gelesen
 * werden sie erst, wenn das ZIP bei ihnen ankommt, Block für Block (auditLogCsv).
 */

/** So viele Einträge liegen höchstens zugleich im Speicher */
export const AUDIT_BLOCK = 200;

export const AUDIT_LOG: BeschriebeneTabelle = {
  path: "protokoll.csv",
  name: "Protokoll",
  beschreibung:
    "Audit-Log zu den Dokumenten des Zeitraums und aus dem Zeitraum: jeder Eintrag mit dem Hash seines Vorgängers und seinem eigenen (SHA-256); statt des Textes einer Mail steht seine Prüfsumme, bei älteren der Text selbst, nach der Löschung ersetzt",
  spalten: [
    { name: "Nr", typ: { art: "zahl", nachkommastellen: 0 } },
    ...["Zeitpunkt", "Akteur", "Tabelle", "Zeile", "Aktion", "Neuer Wert", "Hash Vorgänger", "Hash"].map((name) => ({
      name,
      typ: { art: "text" as const },
    })),
  ],
};

/**
 * Die Zeilen, deren Einträge im Audit-Log zu Dokumenten des Zeitraums gehören: die Dokumente selbst (auch gelöschte,
 * damit ihr Löschnachweis bleibt), ihre Archivnummern, Einordnungen, Löschungen, Mails, Zustellungen und Anhänge
 * zwischen zwei solchen Dokumenten.
 * Tags, Dokumenttyp und Feldwerte kommen über ihre dokument_id dazu (scopedOrganization), auch entfernte.
 */
const scopedDocumentRows = ({ von, bis }: ExportDateRange) => sql`
    with dok as (select d.id from dokumente d where belegt_dokument_tag(d.id) between ${von}::date and ${bis}::date)
    select id::text from dok
    union all select x.id::text from archivnummern x where x.dokument_id in (select id from dok)
    union all select x.id::text from einordnungen x where x.dokument_id in (select id from dok)
    union all select x.id::text from loeschungen x where x.dokument_id in (select id from dok)
    union all select x.id::text from mails x where x.dokument_id in (select id from dok)
    union all select x.id::text from mail_zustellungen x where x.dokument_id in (select id from dok)
    union all select x.id::text from mail_anhaenge x
               where x.mail_dokument_id in (select id from dok) and x.anhang_dokument_id in (select id from dok)
    union all select x.id::text from mail_verweise x
               where x.mail_dokument_id in (select id from dok) and x.dokument_id in (select id from dok)`;

/** Korrespondenten der Liste, die Dokumente des Zeitraums haben: Umbenennungen gehören zu deren Nachweis */
const scopedCorrespondents = ({ von, bis }: ExportDateRange) => sql`
    select dk.korrespondent_id::text from dokument_korrespondenten dk
     where belegt_dokument_tag(dk.dokument_id) between ${von}::date and ${bis}::date`;

const scopedOrganization = ({ von, bis }: ExportDateRange) => sql`
    (table_name in (${sql.join(
      ORGANIZATION_AUDIT_TABLES.map((t) => sql`${t}`),
      sql`, `,
    )})
     and coalesce(new_value, old_value) ->> 'dokument_id' in (
       select d.id::text from dokumente d where belegt_dokument_tag(d.id) between ${von}::date and ${bis}::date))`;

const HIDDEN = "[nur für den Inhaber]";

/**
 * Die neue Zeile eines Eintrags. Der Text einer gelöschten Mail ist durch einen Hinweis ersetzt; bei neueren Mails steht
 * dort nur seine Prüfsumme. Ohne mailboxes fehlt auch, in welches Postfach eine Mail zurückging
 */
const auditValue = (mailboxes: boolean) => sql`
    case when table_name = 'zurueckgelegte_mails' and not ${mailboxes}::boolean
         then new_value || jsonb_build_object('host', ${HIDDEN}::text, 'benutzer', ${HIDDEN}::text, 'ordner', ${HIDDEN}::text,
                                              'meldung', ${HIDDEN}::text)
         when table_name = 'mails' and new_value ->> 'text' is not null and exists (select 1 from loeschungen l
                where l.dokument_id::text = new_value ->> 'dokument_id' and l.bestaetigt_am is not null)
         then jsonb_set(new_value, '{text}', '"[mit der Löschung entfernt]"')
         else new_value end`;

/** Einträge dieser Tabellen geben Kopf, Text, Umschlag oder Feldwerte eines Dokuments wieder, nicht nur seinen Namen */
const CONTENT_TABLES = sql`('mails', 'mail_zustellungen', 'feldwerte')`;

/** Ein Block Einträge: ihre Nummern und die Dokumente, deren Inhalt darin steht */
export type AuditBlock = { seqs: number[]; documents: string[] };

/**
 * Die Einträge bis zur Nummer `until`, in Blöcken, ohne ihren Inhalt: alle zu den Dokumenten des Zeitraums, gleich wann
 * sie entstanden (Eingang und Löschung liegen meist Jahre auseinander), dazu ohne onlyPeriodDocuments alles, was im
 * Zeitraum selbst geschah
 */
export async function selectAuditLog(
  db: Datenbank,
  { von, bis }: ExportDateRange,
  { until, onlyPeriodDocuments }: { until: number; onlyPeriodDocuments: boolean },
): Promise<AuditBlock[]> {
  const rows = await db.execute<AuditBlock>(sql`
    select json_agg(seq order by seq) as seqs,
           coalesce(json_agg(distinct dokument) filter (where dokument is not null), '[]'::json) as documents
      from (select seq, (row_number() over (order by seq) - 1) / ${sql.raw(String(AUDIT_BLOCK))} as block,
                   case when table_name in ${CONTENT_TABLES} then new_value ->> 'dokument_id' end as dokument
              from audit_log
             where seq <= ${until}
               and (${
                 onlyPeriodDocuments
                   ? sql``
                   : sql`(at at time zone 'Europe/Berlin')::date between ${von}::date and ${bis}::date or`
               }
                   ((table_name in ('dokumente', 'archivnummern', 'einordnungen', 'loeschungen', 'mails', 'mail_zustellungen',
                                       'mail_anhaenge', 'mail_verweise')
                       and row_id in (${scopedDocumentRows({ von, bis })}))
                   or (table_name = 'seals' and new_value ->> 'row_id' in (${scopedDocumentRows({ von, bis })}))
                   or (table_name = 'korrespondenten' and row_id in (${scopedCorrespondents({ von, bis })}))
                   or ${scopedOrganization({ von, bis })}))) entries
     group by block order by block`);
  return [...rows];
}

type AuditRow = {
  seq: string;
  at: Date;
  actor: string | null;
  table_name: string;
  row_id: string | null;
  action: string;
  new_value: unknown;
  prev_hash: string;
  row_hash: string;
};

/** protokoll.csv, ein Block nach dem anderen */
export async function* auditLogCsv(
  db: Datenbank,
  blocks: AuditBlock[],
  { mailboxes }: { mailboxes: boolean },
): AsyncGenerator<string> {
  yield csvHeader(columnNames(AUDIT_LOG));
  for (const { seqs } of blocks) {
    const rows = await db.execute<AuditRow>(sql`
      select seq, at, actor, table_name, row_id, action, ${auditValue(mailboxes)} as new_value,
             encode(prev_hash, 'hex') as prev_hash, encode(row_hash, 'hex') as row_hash
        from audit_log
       where seq in (select n::bigint from jsonb_array_elements_text(${JSON.stringify(seqs)}::jsonb) x(n))
       order by seq`);
    yield csvLines(
      [...rows].map((a) => [
        Number(a.seq),
        new Date(a.at).toISOString(),
        a.actor,
        a.table_name,
        a.row_id,
        a.action,
        a.new_value == null ? null : JSON.stringify(a.new_value),
        a.prev_hash,
        a.row_hash,
      ]),
    );
  }
}
