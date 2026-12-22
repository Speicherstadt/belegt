import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { eq, sql } from "drizzle-orm";
import type { Document, Entry, Event } from "../../shared/api/documents.ts";
import type { Finding } from "../../shared/api/operations.ts";
import type { SortOrder } from "../../shared/archive-view.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { archivnummern, dokumente, dokumentTags, einlieferungen } from "../db/schema.ts";
import { dateityp } from "../dokumente/dateityp.ts";
import { type Gruppe, gruppenBedingung } from "../einordnung/einordnung.ts";
import { noteMatches } from "../notes/notes.ts";
import { filterBedingung, type OrdnungFilter } from "../ordnung/filter.ts";
import { tagMitNamen } from "../ordnung/ordnung.ts";
import { fremdeMail, type Sicht, sichtBedingung } from "../zugang/sicht.ts";
import { searchSnippet } from "./search-snippet.ts";

/** Was ein Modul braucht: Datenbank und Speicher kommen von außen, nie aus globalen Variablen */
export interface DocumentEnvironment {
  db: Datenbank;
  speicher: Dateispeicher;
}

/**
 * abgeleitet: neues Dokument aus Seiten eines anderen (server/seiten/), das Original bleibt; import: aus einem anderen
 * Archiv übernommen (server/paperless/)
 */
export const DOCUMENT_SOURCES = ["upload", "mail", "ordner", "api", "abgeleitet", "import"] as const;
export type DocumentSource = (typeof DOCUMENT_SOURCES)[number];

export interface DocumentIntake {
  bytes: Uint8Array;
  fileName: string | null;
  source: DocumentSource;
  actor: string;
  tags?: string[];
  /** ID des Mitarbeiters, der es hochlädt (Tabelle einlieferungen, server/zugang/sicht.ts) */
  submittedBy?: string;
}

/**
 * Nimmt ein Original auf: zuerst die Datei unter ihrem Hash, dann die Zeile, versiegelt und im Audit-Log. Scheitert die
 * Zeile, liegt die Datei schon sicher; eine zweite Aufnahme derselben Datei schreibt sie nicht neu. tags (Namen, etwa
 * die Unterordner des Eingangsordners) setzt sie in derselben Transaktion und legt fehlende Tags an.
 */
export async function ingestDocument(environment: DocumentEnvironment, intake: DocumentIntake): Promise<Document> {
  const sha256 = await environment.speicher.speichern(intake.bytes);
  return mitAkteur(environment.db, intake.actor, (tx) => insertDocument(tx, sha256, intake));
}

/**
 * Die Zeile eines Dokuments, dessen Datei schon unter sha256 im Speicher liegt, in einer laufenden Transaktion mit
 * Akteur; für mehrere Dokumente in einer Transaktion (server/seiten/ableiten.ts)
 */
export async function insertDocument(tx: Tx, sha256: string, intake: Omit<DocumentIntake, "actor">): Promise<Document> {
  const [created] = await tx
    .insert(dokumente)
    .values({
      sha256,
      groesse: intake.bytes.byteLength,
      mimeType: dateityp(intake.bytes),
      dateiname: intake.fileName,
      quelle: intake.source,
    })
    .returning();
  const [a] = await tx
    .select({ nummer: archivnummern.nummer })
    .from(archivnummern)
    .where(eq(archivnummern.dokumentId, created!.id));
  if (intake.submittedBy)
    await tx.insert(einlieferungen).values({ dokumentId: created!.id, nutzerId: intake.submittedBy });
  for (const name of intake.tags ?? []) {
    const tag = await tagMitNamen(tx, name);
    await tx.insert(dokumentTags).values({ dokumentId: created!.id, tagId: tag.id }).onConflictDoNothing();
  }
  return { ...created!, asn: a!.nummer };
}

/** „ASN 123“, „asn123“ oder nur „123“: die gesuchte Archivnummer, sonst null */
export function parseAsn(search: string | undefined): number | null {
  const match = search?.trim().match(/^(?:asn\s*)?(\d{1,15})$/i);
  return match ? Number(match[1]) : null;
}

/** Suche und Filter der Liste: dieselben für die Seite und die Gesamtzahl */
export interface DocumentListQuery {
  search?: string;
  group?: Gruppe;
  today: string;
  /** Was der Zugang sieht (server/zugang/sicht.ts) */
  scope?: Sicht;
  /** Tags, Dokumenttyp und eigene Felder (server/ordnung/filter.ts) */
  organization?: OrdnungFilter;
  /** Auch in Notizen suchen; nicht für Prüfer, die Notizen nicht sehen */
  includeNotes?: boolean;
}

/**
 * Text eines Dokuments wie belegt_suchtext, aber ohne Absender und Betreff der Mail, zu der es als Anhang gehört; für
 * Anhänge, deren Mail die Sicht nicht sieht (Mail und Anhänge nur gemeinsam, server/zugang/sicht.ts)
 */
const ownDocumentText = sql`(select concat_ws(' ', d.dateiname, e.titel, e.korrespondent, m.von, m.betreff, m.text,
         i.erechnung ->> 'nummer', i.erechnung ->> 'verkaeufer', i.text,
         (select string_agg(t.name, ' ') from dokument_tags dt join tags t on t.id = dt.tag_id where dt.dokument_id = d.id),
         (select ty.name from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
           where dd.dokument_id = d.id),
         (select k.name from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
           where dk.dokument_id = d.id),
         (select string_agg(fw.wert_text, ' ') from feldwerte fw where fw.dokument_id = d.id))
    from (select 1) eins left join mails m on m.dokument_id = d.id left join inhalte i on i.dokument_id = d.id)`;

/** Volltext; mit eingeschränkter Sicht trifft ein Anhang einer unsichtbaren Mail nur über seinen eigenen Text */
function fullTextCondition(search: string, scope?: Sicht) {
  const query = sql`websearch_to_tsquery('german', ${search})`;
  if (!scope) return sql`st.vektor @@ ${query}`;
  return sql`(st.vektor @@ ${query}
    and (not ${fremdeMail("d.id", scope)} or to_tsvector('german', ${ownDocumentText}) @@ ${query}))`;
}

/**
 * FROM und WHERE der Liste. Die Suche geht über den Volltext (Postgres, deutsch: „Rechnungen“ findet „Rechnung“) aus
 * Dateiname, Einordnung, Mail, Tags, Dokumenttyp und Textfeldern, dazu über Teile von Dateiname und Titel (findet auch
 * „_100%“ oder Teilwörter), über die Archivnummer („ASN 123“) und auf Wunsch über Notizen.
 */
function documentListSource({
  search,
  group = "alle",
  today,
  scope,
  organization,
  includeNotes = false,
}: DocumentListQuery) {
  const pattern = search?.trim() ? `%${search.trim().replace(/[\\%_]/g, (z) => `\\${z}`)}%` : null;
  return sql`
      from dokumente d
      join archivnummern a on a.dokument_id = d.id
      left join lateral (select * from einordnungen x where x.dokument_id = d.id order by x.erstellt_am desc, x.id desc limit 1) e on true
      left join suchtexte st on st.dokument_id = d.id
     where ${gruppenBedingung(group, today)}
       and ${filterBedingung(organization)}
       and ${sichtBedingung("d.id", scope)}
       and (${pattern}::text is null or d.dateiname ilike ${pattern} or e.titel ilike ${pattern}
            or ${fullTextCondition(search?.trim() ?? "", scope)}
            or a.nummer = ${parseAsn(search)}
            or (${includeNotes && !!search?.trim()} and ${noteMatches(search?.trim() ?? "")}))`;
}

/** Wie viele Dokumente die Liste mit dieser Suche und diesen Filtern hat, über alle Seiten */
export async function countDocuments(db: Datenbank, query: DocumentListQuery): Promise<number> {
  const [z] = await db.execute<{ n: string }>(sql`select count(*) as n ${documentListSource(query)}`);
  return Number(z?.n ?? 0);
}

/** ORDER BY je Sortierung (shared/archive-view.ts); zuletzt immer nach Eingang, damit Seiten stabil bleiben */
const SORT_SQL: Record<SortOrder, ReturnType<typeof sql>> = {
  neu: sql`d.eingegangen_am desc, d.id desc`,
  alt: sql`d.eingegangen_am asc, d.id asc`,
  titel: sql`lower(coalesce(e.titel, d.dateiname, '')) asc, d.eingegangen_am desc, d.id desc`,
  entstanden: sql`belegt_dokument_tag(d.id) desc, d.eingegangen_am desc, d.id desc`,
  frist: sql`e.frist_bis asc nulls last, d.eingegangen_am desc, d.id desc`,
};

/** Ob das Dokument je anders als „frei“ eingeordnet war; dann entsteht beim Löschen ein Antrag (server/loeschung/loeschung.ts) */
export async function wasEverNonFree(db: Datenbank, id: string): Promise<boolean> {
  const [z] = await db.execute<{ anders: boolean }>(
    sql`select exists (select 1 from einordnungen where dokument_id = ${id}::uuid and art <> 'frei') as anders`,
  );
  return z?.anders ?? false;
}

/** Eine Seite der Liste, neueste zuerst; offset überspringt so viele Einträge (Seiten in server/http/dokumente.ts) */
export async function listDocuments(
  db: Datenbank,
  {
    limit = 50,
    offset = 0,
    sortOrder = "neu",
    ...query
  }: DocumentListQuery & { limit?: number; offset?: number; sortOrder?: SortOrder },
): Promise<Entry[]> {
  const rows = await db.execute<{
    id: string;
    sha256: string;
    groesse: string;
    mime_type: string;
    dateiname: string | null;
    quelle: string;
    eingegangen_am: Date;
    asn: string;
    art: Entry["art"];
    frist_bis: string | null;
    titel: string | null;
    tags: Entry["tags"];
    dokumenttyp: Entry["dokumenttyp"];
    korrespondent: Entry["korrespondent"];
    vorschaubild: boolean;
    seiten: number | null;
    ausschnitt: string | null;
  }>(sql`
    select d.*, a.nummer as asn, e.art, e.frist_bis::text as frist_bis, e.titel,
           (select coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'farbe', t.farbe)
                                     order by lower(t.name)), '[]'::json)
              from dokument_tags dt join tags t on t.id = dt.tag_id where dt.dokument_id = d.id) as tags,
           (select json_build_object('id', ty.id, 'name', ty.name)
              from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
             where dd.dokument_id = d.id) as dokumenttyp,
           (select json_build_object('id', k.id, 'name', k.name)
              from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
             where dk.dokument_id = d.id) as korrespondent,
           exists (select 1 from vorschaubilder v where v.dokument_id = d.id and v.bild is not null) as vorschaubild,
           (select v.seiten from vorschaubilder v where v.dokument_id = d.id) as seiten,
           ${searchSnippet(query.search?.trim() ?? "")} as ausschnitt
      ${documentListSource(query)}
     order by ${SORT_SQL[sortOrder]}
     limit ${limit} offset ${offset}`);
  return [...rows].map((z) => ({
    id: z.id,
    sha256: z.sha256,
    groesse: Number(z.groesse),
    mimeType: z.mime_type,
    dateiname: z.dateiname,
    quelle: z.quelle,
    eingegangenAm: new Date(z.eingegangen_am),
    asn: Number(z.asn),
    art: z.art,
    fristBis: z.frist_bis,
    titel: z.titel,
    tags: z.tags,
    dokumenttyp: z.dokumenttyp,
    korrespondent: z.korrespondent,
    vorschaubild: z.vorschaubild,
    seiten: z.seiten,
    ausschnitt: z.ausschnitt,
  }));
}

export async function loadDocument(db: Datenbank, id: string): Promise<Document | null> {
  const [d] = await db
    .select({ dokument: dokumente, asn: archivnummern.nummer })
    .from(dokumente)
    .innerJoin(archivnummern, eq(archivnummern.dokumentId, dokumente.id))
    .where(eq(dokumente.id, id));
  return d ? { ...d.dokument, asn: d.asn } : null;
}

/** Befunde zu Hash-Kette, Kopf und Siegeln aus Postgres (belegt_integrity_problems) */
export async function listIntegrityFindings(db: Datenbank | Tx): Promise<Finding[]> {
  const rows = await db.execute<{
    art: string;
    tabelle: string;
    zeile: string | null;
    seq: string | null;
    befund: string;
  }>(sql`select art, tabelle, zeile, seq, befund from belegt_integrity_problems(100)`);
  return [...rows].map((z) => ({ ...z, seq: z.seq === null ? null : Number(z.seq) }));
}

/**
 * Was das Audit-Log zu einem Dokument verzeichnet: seine Zeile, seine Einordnungen und Verlängerungen, Tags, Dokumenttyp, Korrespondent
 * und Feldwerte,
 * Ableitungen in beide Richtungen, Notizen (ohne Text; nicht für Prüfer) und sein Siegel, in der Reihenfolge der Kette
 */
export async function documentHistory(
  db: Datenbank,
  id: string,
  { includeNotes = true, scope }: { includeNotes?: boolean; scope?: Sicht } = {},
): Promise<{ ereignisse: Event[]; siegel: string | null }> {
  const events = await db.execute<{
    seq: string;
    at: Date;
    actor: string | null;
    action: string;
    table_name: string;
    detail: string | null;
    richtung: "aus" | "daraus" | null;
  }>(sql`
    select a.seq, a.at, a.actor, a.action, a.table_name,
           case when a.table_name = 'ableitungen'
                then case when a.new_value ->> 'dokument_id' = ${id} then 'aus' else 'daraus' end end as richtung,
           case a.table_name
             -- Der Korrespondent, wie ihn die versiegelte Einordnung festhält, auch nach Umbenennen in der Liste
             when 'einordnungen' then a.new_value ->> 'korrespondent'
             -- Der Tag einer Verlängerung; ohne ihn sagt new_value ->> 'unbefristet', ob sie gilt oder aufgehoben ist
             when 'verlaengerungen' then coalesce(a.new_value ->> 'bis',
                                                  case when (a.new_value ->> 'unbefristet')::boolean then 'unbefristet' end)
             when 'dokument_tags' then (select t.name from tags t
                                         where t.id::text = coalesce(a.new_value, a.old_value) ->> 'tag_id')
             when 'dokument_dokumenttypen' then (select ty.name from dokumenttypen ty
                                                  where ty.id::text = coalesce(a.new_value, a.old_value) ->> 'dokumenttyp_id')
             when 'dokument_korrespondenten' then (select k.name from korrespondenten k
                                                    where k.id::text = coalesce(a.new_value, a.old_value) ->> 'korrespondent_id')
             when 'feldwerte' then (select f.name from felder f
                                     where f.id::text = coalesce(a.new_value, a.old_value) ->> 'feld_id')
             when 'ableitungen' then a.new_value ->> 'operation'
           end as detail
      from audit_log a
     where (a.table_name = 'dokumente' and a.row_id = ${id})
        or (a.table_name in ('einordnungen', 'verlaengerungen') and a.new_value ->> 'dokument_id' = ${id})
        or (a.table_name in ('dokument_tags', 'dokument_dokumenttypen', 'dokument_korrespondenten', 'feldwerte')
            and coalesce(a.new_value, a.old_value) ->> 'dokument_id' = ${id})
        -- Eine Ableitung nur, wenn die Sicht auch das andere Dokument sieht
        or (a.table_name = 'ableitungen'
            and ((a.new_value ->> 'dokument_id' = ${id} and ${sichtBedingung("(a.new_value ->> 'quelle_id')::uuid", scope)})
                 or (a.new_value ->> 'quelle_id' = ${id}
                     and ${sichtBedingung("(a.new_value ->> 'dokument_id')::uuid", scope)})))
        or (${includeNotes} and a.table_name = 'notizen' and coalesce(a.new_value, a.old_value) ->> 'dokument_id' = ${id})
        or (${includeNotes} and a.table_name = 'notiz_widerrufe'
            and coalesce(a.new_value, a.old_value) ->> 'notiz_id' in (
              select x.row_id from audit_log x where x.table_name = 'notizen' and x.new_value ->> 'dokument_id' = ${id}))
        or (a.table_name = 'seals' and a.new_value ->> 'row_id' in (
              select ${id} union all select x.id::text from einordnungen x where x.dokument_id = ${id}::uuid))
     order by a.seq`);
  const [seal] = await db.execute<{ digest: string }>(
    sql`select digest from seals where table_name = 'dokumente' and row_id = ${id}`,
  );
  return {
    ereignisse: [...events].map((e) => ({
      seq: Number(e.seq),
      at: new Date(e.at).toISOString(),
      akteur: e.actor,
      aktion: e.action,
      tabelle: e.table_name,
      detail: e.detail,
      ...(e.richtung ? { richtung: e.richtung } : {}),
    })),
    siegel: seal?.digest ?? null,
  };
}

/**
 * Prüft jede Datei im Speicher gegen ihren Hash: fehlt sie oder passt sie nicht mehr, ist das ein Befund. Gelöschte
 * Dokumente haben keine Datei mehr und zählen nicht. Liest jede Datei einmal; bei vielen Dokumenten dauert das.
 */
export async function listFileIntegrityFindings(
  { db, speicher }: DocumentEnvironment,
  maxFindings = 100,
): Promise<{ geprueft: number; befunde: Finding[] }> {
  const rows = await db.execute<{ id: string; sha256: string }>(sql`
    select d.id, d.sha256 from dokumente d
     where not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am, d.id`);
  const findings: Finding[] = [];
  const checkedByHash = new Map<string, string | null>();
  for (const z of rows) {
    if (!checkedByHash.has(z.sha256)) {
      checkedByHash.set(
        z.sha256,
        await speicher.laden(z.sha256).then(
          () => null,
          (err: { code?: string }) => (err?.code === "ENOENT" ? "Datei fehlt" : "Datei passt nicht zu ihrem Hash"),
        ),
      );
    }
    const finding = checkedByHash.get(z.sha256);
    if (finding && findings.length < maxFindings)
      findings.push({ art: "datei", tabelle: "dokumente", zeile: z.id, seq: null, befund: finding });
  }
  return { geprueft: rows.length, befunde: findings };
}
