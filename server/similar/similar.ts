import { sql } from "drizzle-orm";
import type { Similar } from "../../shared/api/documents.ts";
import type { Datenbank } from "../db/client.ts";
import { runWithoutJit } from "../db/run-without-jit.ts";
import { foreignFiles, idList, ids, latestClassification, ownText, rowsOf } from "../dokumente/search.ts";
import { nichtGeloescht } from "../loeschung/loeschung.ts";
import { fremdeMail, type Sicht, sichtBedingung } from "../zugang/sicht.ts";

/*
 * Ähnliche Dokumente aus dem Volltext, ohne Erweiterung wie pg_trgm: Aus dem Suchtext des Dokuments (suchtexte, deutsch
 * normalisiert) nimmt Belegt die Lexeme, die darin oft und im übrigen Archiv selten vorkommen (Häufigkeit mal
 * log(Dokumente / Dokumente mit dem Lexem), wie tf-idf), fragt nach jedem davon mit ODER und ordnet die Treffer nach
 * ts_rank. Bei einem Anhang, dessen Mail die Sicht nicht sieht, zählt nur sein eigener Text (server/dokumente/search.ts).
 * Lexeme, die nur dieses Dokument hat, helfen nicht und fallen weg, Zahlen und sehr kurze Wörter auch.
 */

/** Bis zu limit ähnliche Dokumente, ohne gelöschte; mit Sicht (Prüfer, Mitarbeiter) nur solche darin */
export async function similarDocuments(
  db: Datenbank,
  id: string,
  { limit = 5, sicht: scope }: { limit?: number; sicht?: Sicht } = {},
): Promise<Similar[]> {
  const matches = sql`select d.id from ${rowsOf(sql`dokumente`, "id", ids("hits"))} d
     where d.id <> ${id} and ${nichtGeloescht} and ${sichtBedingung("d.id", scope)}`;
  const rows = await runWithoutJit<{
    id: string;
    asn: string;
    dateiname: string | null;
    titel: string | null;
    mime_type: string;
    vorschaubild: boolean;
  }>(
    db,
    sql`
    with eigen as (
      select u.lexeme, coalesce(array_length(u.positions, 1), 1) as tf
        from (select case when ${fremdeMail("d.id", scope, "few")} then to_tsvector('german', ${ownText})
                          else st.vektor end as vektor
                from dokumente d join suchtexte st on st.dokument_id = d.id ${latestClassification}
               where d.id = ${id}) s, unnest(s.vektor) u
       where length(u.lexeme) >= 3
         and u.lexeme !~ '^[0-9.,:/-]+$'
         and u.lexeme !~ '[''\\\\:&|!()<>*]'
       order by tf desc, u.lexeme
       limit 40),
    gesamt as (select greatest(count(*), 1) as n from suchtexte),
    gewichtet as (
      select e.lexeme, e.tf * ln((select n from gesamt)::numeric / df.n) as gewicht
        from eigen e
        cross join lateral (select count(*) as n from suchtexte s
                             where s.vektor @@ quote_literal(e.lexeme)::tsquery) df
       where df.n > 1
       order by gewicht desc, e.lexeme
       limit 12),
    frage as (select string_agg(quote_literal(lexeme), ' | ')::tsquery as q from gewichtet),
    ${idList("hits", sql`select st.dokument_id from frage f join suchtexte st on f.q is not null and st.vektor @@ f.q`)},
    ${idList("matches", matches)},
    ${idList("foreign_files", foreignFiles(ids("matches"), scope))}
    select d.id, a.nummer as asn, d.dateiname, e.titel, d.mime_type,
           exists (select 1 from vorschaubilder v where v.dokument_id = d.id and v.bild is not null) as vorschaubild
      from frage f
      cross join ${rowsOf(sql`dokumente`, "id", ids("matches"))} d
      join archivnummern a on a.dokument_id = d.id
      ${latestClassification}
      cross join lateral (select case when d.id in ${ids("foreign_files")} then to_tsvector('german', ${ownText})
                                      else (select vektor from suchtexte where dokument_id = d.id) end as vektor
                          offset 0) t
     where (d.id not in ${ids("foreign_files")} or t.vektor @@ f.q)
     order by ts_rank(t.vektor, f.q) desc, d.eingegangen_am desc, d.id
     limit ${limit}`,
  );
  return [...rows].map((z) => ({
    id: z.id,
    asn: Number(z.asn),
    dateiname: z.dateiname,
    titel: z.titel,
    mimeType: z.mime_type,
    vorschaubild: z.vorschaubild,
  }));
}
