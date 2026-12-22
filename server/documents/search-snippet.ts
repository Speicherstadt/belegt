import { sql } from "drizzle-orm";

/** Ausschnitt aus dem eigenen Text des Dokuments (Inhalt oder Mail), nur wenn die Suche darin trifft */
export function searchSnippet(search: string) {
  if (!search) return sql`null::text`;
  const query = sql`websearch_to_tsquery('german', ${search})`;
  return sql`(select ts_headline('german', q.text, ${query},
                'StartSel=' || chr(2) || ', StopSel=' || chr(3) || ', MaxWords=30, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "')
                from (select coalesce(nullif(i.text, ''), m.text) as text
                        from (select 1) eins
                        left join inhalte i on i.dokument_id = d.id
                        left join mails m on m.dokument_id = d.id) q
               where q.text is not null and to_tsvector('german', q.text) @@ ${query})`;
}
