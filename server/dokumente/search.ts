import { type SQL, sql } from "drizzle-orm";
import { containsPattern } from "../db/like.ts";
import { nichtGeloescht } from "../loeschung/loeschung.ts";
import { noteMatchIds } from "../notes/notes.ts";
import { type Sicht, sichtBedingung } from "../zugang/sicht.ts";

/*
 * Die Suche der Liste (server/dokumente/dokumente.ts): welche Dokumente ein Suchtext trifft und welche davon zuerst
 * kommen. Postgres geht immer von den Treffern zu den Dokumenten: Jede Zwischenmenge, zuletzt die sichtbaren Treffer,
 * rechnet es einmal aus (idList), und erst zu denen holt es Nummer und Einordnung. In einer einzigen Abfrage ging es
 * die Treffer für jedes Dokument neu durch, sobald es ihre Zahl falsch schätzte, etwa ohne Statistik zu leeren Tabellen
 * (Test in server/dokumente/search-speed.test.ts).
 * d ist die Zeile aus dokumente, e ihre neueste Einordnung.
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
export const ownText = sql`(select concat_ws(' ', d.dateiname, e.titel, e.korrespondent, m.von, m.betreff,
         case when ${nichtGeloescht} then belegt_mail_text(m.text) end,
         i.erechnung ->> 'nummer', i.erechnung ->> 'verkaeufer', i.text,
         (select string_agg(t.name, ' ') from dokument_tags dt join tags t on t.id = dt.tag_id where dt.dokument_id = d.id),
         (select ty.name from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
           where dd.dokument_id = d.id),
         (select k.name from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
           where dk.dokument_id = d.id),
         (select string_agg(fw.wert_text, ' ') from feldwerte fw where fw.dokument_id = d.id))
    from (select 1) eins left join mails m on m.dokument_id = d.id left join inhalte i on i.dokument_id = d.id)`;

/** Eine Menge von IDs als CTE mit einer Zeile; ids(name) schlägt darin nach */
export const idList = (name: string, query: SQL) =>
  sql`${sql.raw(name)} (ids) as materialized (select array(${query}))`;
export const ids = (name: string) => sql`(select unnest(ids) from ${sql.raw(name)})`;

const NO_IDS = sql`select null::uuid where false`;

/**
 * Die Zeilen einer Tabelle zu den IDs aus query. Mit offset 0 prüft Postgres die übrigen Bedingungen erst danach: Eine
 * Sicht mit hohen Anlaufkosten verleitet es sonst dazu, die ganze Tabelle mit allen IDs zu vergleichen
 */
export const rowsOf = (table: SQL, column: string, query: SQL) =>
  sql`(select r.* from (${query}) q (id) join ${table} r on r.${sql.raw(column)} = q.id offset 0)`;

/** Welche der Dateien aus query Anhänge einer Mail sind, die die Sicht nicht sieht: Bei ihnen zählt nur ownText */
export const foreignFiles = (query: SQL, sicht?: Sicht) =>
  sicht
    ? sql`select x.anhang_dokument_id from ${rowsOf(sql`mail_anhaenge`, "anhang_dokument_id", query)} x
           where not ${sichtBedingung("x.mail_dokument_id", sicht)}`
    : NO_IDS;

/** IDs der Dokumente, deren Dateiname oder heutiger Titel den Text enthält, auch als Teil eines Worts */
function nameIds(text: string): SQL {
  const pattern = containsPattern(text);
  return sql`select x.id from dokumente x where x.dateiname ilike ${pattern}
    union select x.dokument_id from einordnungen x where x.titel ilike ${pattern}
             and not exists (select 1 from einordnungen y where y.dokument_id = x.dokument_id
                              and (y.erstellt_am, y.id) > (x.erstellt_am, x.id))`;
}

/**
 * WITH der Liste mit Suchtext; hits sind alle Treffer, noch ohne Sicht, Gruppe und Filter: Der Suchtext trifft
 * Dateiname oder heutigen Titel (auch ein Teilwort), Volltext, Archivnummer oder, mit notes, eine Notiz. Jeder Weg sucht
 * für sich, damit der Volltext seinen Index nutzt; mit OR über alle Wege liest Postgres jeden Suchtext des Archivs.
 *
 * Bei foreign_files entscheidet allein der eigene Text. Wer nur Wörter sucht, trifft damit höchstens weniger als mit
 * dem vollen Text, es genügen also die Treffer (der Rang braucht auch die aus Name und Notiz). Mit Ausschluss oder
 * Wortfolge (exact) gilt das nicht, dann kommen alle Anhänge in Frage.
 */
export function searchHits(text: string, { sicht, notes }: { sicht?: Sicht; notes: boolean }): SQL {
  const candidates = sql`${ids("full_text")} union ${ids("named")} union ${ids("noted")}
    union select anhang_dokument_id from mail_anhaenge where (select exact from question)`;
  const ways = [
    ids("named"),
    sql`select t.id from (${ids("full_text")}) t (id) where t.id not in ${ids("foreign_files")}`,
    sql`select x.dokument_id from archivnummern x where x.nummer = ${archivnummerAus(text)}`,
    ids("noted"),
    ...(sicht
      ? [
          sql`select d.id from (${ids("foreign_files")}) f (id) join dokumente d on d.id = f.id ${latestClassification}
               where case when ${sichtBedingung("d.id", sicht)}
                          then to_tsvector('german', ${ownText}) @@ (select query from question) end`,
        ]
      : []),
  ];
  return sql`with question as materialized (
      select q as query, q::text ~ '[!<]' as exact from websearch_to_tsquery('german', ${text}) q),
    ${idList("named", nameIds(text))},
    ${idList("full_text", sql`select st.dokument_id from question q join suchtexte st on st.vektor @@ q.query`)},
    ${idList("noted", notes ? noteMatchIds(text) : NO_IDS)},
    ${idList("foreign_files", foreignFiles(candidates, sicht))},
    ${idList("hits", sql.join(ways, sql` union `))}`;
}

/** So viele Treffer, die neuesten, bekommen einen Rang aus ihrem Text; alle bei einem häufigen Wort dauerte zu lange */
const RANKED_HITS = 3_000;

/**
 * IDs für „Beste Treffer“ aus source (FROM der Liste): die gesuchte Archivnummer, dann Titel und Dateinamen
 * mit dem Suchtext, dann alles nach ts_rank, worin ein Wort aus Titel oder Dateiname am meisten zählt (Gewicht A),
 * zuletzt nach Eingang. Auch der Rang von foreign_files kommt nur aus ihrem eigenen Text.
 */
export function bestHits(text: string, source: SQL): SQL {
  return sql`select d.id from (
      select d.id, d.dateiname, d.eingegangen_am, a.nummer,
             row_number() over (order by d.eingegangen_am desc, d.id desc) as position ${source}) d
    order by case when d.nummer = ${archivnummerAus(text)} then 0 when d.id in ${ids("named")} then 1 else 2 end,
             case when d.position <= ${RANKED_HITS} then (
               select ts_rank(setweight(to_tsvector('german', concat_ws(' ', d.dateiname, e.titel)), 'A')
                                || case when d.id in ${ids("foreign_files")} then to_tsvector('german', ${ownText})
                                        else st.vektor end, (select query from question))
                 from suchtexte st ${latestClassification} where st.dokument_id = d.id) end desc nulls last,
             d.position`;
}
