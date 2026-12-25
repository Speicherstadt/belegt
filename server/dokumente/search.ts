import { type SQL, sql } from "drizzle-orm";
import { containsPattern } from "../db/like.ts";
import { nichtGeloescht } from "../loeschung/loeschung.ts";
import { noteMatchIds } from "../notes/notes.ts";
import { fremdeMail, type Sicht } from "../zugang/sicht.ts";

/*
 * Die Suche der Liste (server/dokumente/dokumente.ts): welche Dokumente ein Suchtext trifft und welche davon zuerst
 * kommen. Die Ausdrücke nutzen die Namen der Liste: d dokumente, a archivnummern, e neueste Einordnung, st suchtexte.
 */

/** Die neueste Einordnung zu d, als e */
export const latestClassification = sql`left join lateral (select * from einordnungen x where x.dokument_id = d.id
    order by x.erstellt_am desc, x.id desc limit 1) e on true`;

/** „ASN 123“, „asn123“ oder nur „123“: die gesuchte Archivnummer, sonst null */
export function archivnummerAus(suche: string | undefined): number | null {
  const treffer = suche?.trim().match(/^(?:asn\s*)?(\d{1,15})$/i);
  return treffer ? Number(treffer[1]) : null;
}

/**
 * Text eines Dokuments wie belegt_suchtext, aber ohne Absender und Betreff der Mail, zu der es als Anhang gehört; für
 * Anhänge, deren Mail die Sicht nicht sieht (Mail und Anhänge nur gemeinsam, server/zugang/sicht.ts)
 */
const eigenerText = sql`(select concat_ws(' ', d.dateiname, e.titel, e.korrespondent, m.von, m.betreff,
         case when ${nichtGeloescht} then belegt_mail_text(m.text) end,
         i.erechnung ->> 'nummer', i.erechnung ->> 'verkaeufer', i.text,
         (select string_agg(t.name, ' ') from dokument_tags dt join tags t on t.id = dt.tag_id where dt.dokument_id = d.id),
         (select ty.name from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
           where dd.dokument_id = d.id),
         (select k.name from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
           where dk.dokument_id = d.id),
         (select string_agg(fw.wert_text, ' ') from feldwerte fw where fw.dokument_id = d.id))
    from (select 1) eins left join mails m on m.dokument_id = d.id left join inhalte i on i.dokument_id = d.id)`;

const tsquery = (text: string) => sql`websearch_to_tsquery('german', ${text})`;

/**
 * IDs der Volltexttreffer aus dem Index. Die Frage steht als Zeile da (offset 0), nicht als Konstante: Bei einem
 * häufigen Wort läse Postgres sonst jeden Suchtext, weil es das Auspacken langer Texte nicht mitrechnet.
 */
const indexHits = (text: string) =>
  sql`select st.dokument_id from (select ${tsquery(text)} as query offset 0) f join suchtexte st on st.vektor @@ f.query`;

/** Mit eingeschränkter Sicht trifft ein Anhang einer unsichtbaren Mail nur über seinen eigenen Text */
function fullTextIds(text: string, sicht?: Sicht): SQL {
  if (!sicht) return indexHits(text);
  const isAttachment = sql`exists (select 1 from mail_anhaenge x where x.anhang_dokument_id = h.dokument_id)`;
  return sql`(with h as materialized (${indexHits(text)})
    select h.dokument_id from h where not ${isAttachment}
    union all
    select d.id from h join dokumente d on d.id = h.dokument_id ${latestClassification}
     where ${isAttachment}
       and (not ${fremdeMail("d.id", sicht)} or to_tsvector('german', ${eigenerText}) @@ ${tsquery(text)}))`;
}

/** IDs der Dokumente, deren Dateiname oder heutiger Titel den Text enthält, auch als Teil eines Worts */
function nameIds(text: string): SQL {
  const pattern = containsPattern(text);
  return sql`select x.id from dokumente x where x.dateiname ilike ${pattern}
    union select x.dokument_id from einordnungen x where x.titel ilike ${pattern}
             and not exists (select 1 from einordnungen y where y.dokument_id = x.dokument_id
                              and (y.erstellt_am, y.id) > (x.erstellt_am, x.id))`;
}

/**
 * Bedingung für d: Der Suchtext trifft Dateiname oder heutigen Titel (auch ein Teilwort), Volltext, Archivnummer oder,
 * mit notes, eine Notiz; ohne Suchtext jedes Dokument. Jeder Weg sucht für sich, damit der Volltext seinen Index
 * nutzt; mit OR über alle Wege liest Postgres jeden Suchtext des Archivs.
 */
export function searchCondition(text: string, { sicht, notes }: { sicht?: Sicht; notes: boolean }): SQL {
  if (!text) return sql`true`;
  const ways = [
    nameIds(text),
    fullTextIds(text, sicht),
    sql`select x.dokument_id from archivnummern x where x.nummer = ${archivnummerAus(text)}`,
    ...(notes ? [noteMatchIds(text)] : []),
  ];
  return sql`d.id in (${sql.join(ways, sql` union `)})`;
}

/** So viele Treffer, die neuesten, bekommen einen Rang aus ihrem Text; alle bei einem häufigen Wort dauerte zu lange */
const RANKED_HITS = 3_000;

/**
 * ORDER BY für „Beste Treffer“: die gesuchte Archivnummer, dann Titel und Dateinamen mit dem Suchtext, dann alles nach
 * ts_rank, worin ein Wort aus Titel oder Dateiname am meisten zählt (Gewicht A). Der Rang eines Anhangs, dessen Mail
 * die Sicht nicht sieht, kommt nur aus seinem eigenen Text: Sonst verriete die Reihenfolge, was in Betreff und Absender
 * der Mail steht.
 */
export function relevance(text: string, sicht?: Sicht): SQL {
  const vector = sicht
    ? sql`case when ${fremdeMail("d.id", sicht)} then to_tsvector('german', ${eigenerText}) else st.vektor end`
    : sql`st.vektor`;
  return sql`case when a.nummer = ${archivnummerAus(text)} then 0 when d.id in (${nameIds(text)}) then 1 else 2 end,
             case when row_number() over (order by d.eingegangen_am desc, d.id desc) <= ${RANKED_HITS} then (
               select ts_rank(setweight(to_tsvector('german', concat_ws(' ', d.dateiname, e.titel)), 'A') || ${vector},
                              ${tsquery(text)})
                 from suchtexte st ${latestClassification} where st.dokument_id = d.id) end desc nulls last`;
}
