import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Document, Entry, Event } from "../../shared/api/documents.ts";
import type { Finding } from "../../shared/api/operations.ts";
import type { SortOrder } from "../../shared/archive-view.ts";
import { parseMailSearch } from "../../shared/mail-search.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { runWithoutJit } from "../db/run-without-jit.ts";
import { archivnummern, dokumente, dokumentTags, einlieferungen } from "../db/schema.ts";
import { detectMimeType } from "../documents/mime-type.ts";
import { type Gruppe, gruppenBedingung } from "../einordnung/einordnung.ts";
import { filterBedingung, type OrdnungFilter } from "../ordnung/filter.ts";
import { combineMailFilters } from "../ordnung/mail-filter.ts";
import { tagMitNamen } from "../ordnung/ordnung.ts";
import { keepFiles } from "../speicher/file-locks.ts";
import { type Sicht, sichtBedingung } from "../zugang/sicht.ts";
import { ausschnittAus } from "./ausschnitt.ts";
import { bestHits, idList, ids, latestClassification, rowsOf, searchHits } from "./search.ts";

/** Was ein Modul braucht: Datenbank und Speicher kommen von außen, nie aus globalen Variablen */
export interface Umgebung {
  db: Datenbank;
  speicher: Dateispeicher;
}

/** Ein Dokument mit seiner Archivnummer (ASN), die ein Trigger beim Einfügen vergibt */
export type Dokument = Document;

/**
 * abgeleitet: neues Dokument aus Seiten eines anderen (server/seiten/), das Original bleibt; import: aus einem anderen
 * Archiv übernommen (server/paperless/)
 */
export const QUELLEN = ["upload", "mail", "ordner", "api", "abgeleitet", "import"] as const;
export type Quelle = (typeof QUELLEN)[number];

export interface Eingang {
  bytes: Uint8Array;
  dateiname: string | null;
  quelle: Quelle;
  akteur: string;
  tags?: string[];
  /** ID des Mitarbeiters, der es hochlädt (Tabelle einlieferungen, server/zugang/sicht.ts) */
  einlieferer?: string;
}

/**
 * Nimmt ein Original auf: zuerst die Datei unter ihrem Hash, dann die Zeile, versiegelt und im Audit-Log. Scheitert die
 * Zeile, liegt die Datei schon sicher; eine zweite Aufnahme derselben Datei schreibt sie nicht neu. tags (Namen, etwa
 * die Unterordner des Eingangsordners) setzt sie in derselben Transaktion und legt fehlende Tags an.
 */
export async function aufnehmen(umgebung: Umgebung, eingang: Eingang): Promise<Dokument> {
  const sha256 = await umgebung.speicher.speichern(eingang.bytes);
  return mitAkteur(umgebung.db, eingang.akteur, async (tx) => {
    await keepFiles(tx, umgebung.speicher, [{ sha256, bytes: eingang.bytes }]);
    return zeileAnlegen(tx, sha256, eingang);
  });
}

/**
 * Die Zeile eines Dokuments, dessen Datei schon unter sha256 im Speicher liegt, in einer laufenden Transaktion mit
 * Akteur, die sie vorher mit keepFiles gesperrt hat (server/speicher/file-locks.ts); für mehrere Dokumente in einer Transaktion (server/seiten/ableiten.ts)
 */
export async function zeileAnlegen(tx: Tx, sha256: string, eingang: Omit<Eingang, "akteur">): Promise<Dokument> {
  const [neu] = await tx
    .insert(dokumente)
    .values({
      sha256,
      groesse: eingang.bytes.byteLength,
      mimeType: detectMimeType(eingang.bytes),
      dateiname: eingang.dateiname,
      quelle: eingang.quelle,
    })
    .returning();
  const [a] = await tx
    .select({ nummer: archivnummern.nummer })
    .from(archivnummern)
    .where(eq(archivnummern.dokumentId, neu!.id));
  if (eingang.einlieferer)
    await tx.insert(einlieferungen).values({ dokumentId: neu!.id, nutzerId: eingang.einlieferer });
  for (const name of eingang.tags ?? []) {
    const tag = await tagMitNamen(tx, name);
    await tx.insert(dokumentTags).values({ dokumentId: neu!.id, tagId: tag.id }).onConflictDoNothing();
  }
  return { ...neu!, asn: a!.nummer };
}

export type Eintrag = Entry;

/** Suche und Filter der Liste: dieselben für die Seite und die Gesamtzahl */
export interface ListenAbfrage {
  /** Suchtext, auch mit Kürzeln für Mails wie „von:“ (shared/mail-search.ts) */
  suche?: string;
  gruppe?: Gruppe;
  heute: string;
  /** Was der Zugang sieht (server/zugang/sicht.ts) */
  sicht?: Sicht;
  /** Tags, Dokumenttyp, eigene Felder, Mail (server/ordnung/filter.ts) */
  ordnung?: OrdnungFilter;
  /** Auch in Notizen suchen; nicht für Prüfer, die Notizen nicht sehen */
  notizen?: boolean;
  /** „An“ trifft auch Empfänger, die nur im SMTP-Umschlag stehen (BCC); nur mit canSeeEnvelopes (shared/roles.ts) */
  umschlag?: boolean;
}

/** Nimmt die Kürzel für Mails aus dem Suchtext und legt sie zum Filter; danach unterscheidet sie nichts mehr */
function withMailShortcuts(abfrage: ListenAbfrage): ListenAbfrage {
  const { text, mail } = parseMailSearch(abfrage.suche ?? "");
  const ordnung = { ...abfrage.ordnung, mail: combineMailFilters(abfrage.ordnung?.mail, mail) };
  return { ...abfrage, suche: text, ordnung };
}

/** Gruppen, deren Bedingung (gruppenBedingung) die Einordnung e nicht nennt */
const GROUPS_WITHOUT_CLASSIFICATION: Gruppe[] = ["alle", "geloescht", "erechnung_ungueltig"];

/**
 * WITH und FROM der Liste, mit Suchtext nur aus den passenden, sichtbaren Treffern (matches). Die Suche geht über den
 * Volltext (Postgres, deutsch: „Rechnungen“ findet „Rechnung“) aus Dateiname, Einordnung, Mail, Tags, Dokumenttyp und
 * Textfeldern, dazu über Teile von Dateiname und Titel (findet auch „_100%“ oder Teilwörter), über die Archivnummer
 * („ASN 123“) und auf Wunsch über Notizen (server/dokumente/search.ts).
 */
function listenQuelle(
  { suche = "", gruppe = "alle", heute, sicht, ordnung, notizen = false, umschlag = false }: ListenAbfrage,
  sort?: SortOrder,
) {
  // Die neueste Einordnung je Dokument kostet bei vielen Treffern am meisten: nur, wenn Gruppe oder Sortierung sie braucht
  const grouped = GROUPS_WITHOUT_CLASSIFICATION.includes(gruppe) ? sql`` : latestClassification;
  const sorted = sort === "titel" || sort === "frist" ? latestClassification : sql``;
  const conditions = sql`${gruppenBedingung(gruppe, heute)}
       and ${filterBedingung(ordnung, umschlag)}
       and ${sichtBedingung("d.id", sicht)}`;
  const text = suche.trim();
  if (!text) {
    const classified = grouped === latestClassification ? grouped : sorted;
    return { text, hits: sql``, source: sql`from dokumente d ${classified} where ${conditions}` };
  }
  const matches = sql`select d.id from ${rowsOf(sql`dokumente`, "id", ids("hits"))} d ${grouped} where ${conditions}`;
  return {
    text,
    hits: sql`${searchHits(text, { sicht, notes: notizen })}, ${idList("matches", matches)}`,
    source: sql`from ${rowsOf(sql`dokumente`, "id", ids("matches"))} d
      join archivnummern a on a.dokument_id = d.id ${sorted}`,
  };
}

/** Wie viele Dokumente die Liste mit dieser Suche und diesen Filtern hat, über alle Seiten */
export async function anzahl(db: Datenbank, abfrage: ListenAbfrage): Promise<number> {
  const { hits, source } = listenQuelle(withMailShortcuts(abfrage));
  const [z] = await runWithoutJit<{ n: string }>(db, sql`${hits} select count(*) as n ${source}`);
  return Number(z?.n ?? 0);
}

/** ORDER BY je Sortierung (shared/archive-view.ts); zuletzt immer nach Eingang, damit Seiten stabil bleiben */
const REIHENFOLGE: Record<Exclude<SortOrder, "treffer">, SQL> = {
  neu: sql`d.eingegangen_am desc, d.id desc`,
  alt: sql`d.eingegangen_am asc, d.id asc`,
  titel: sql`lower(coalesce(e.titel, d.dateiname, '')) asc, d.eingegangen_am desc, d.id desc`,
  entstanden: sql`belegt_dokument_tag(d.id) desc, d.eingegangen_am desc, d.id desc`,
  frist: sql`e.frist_bis asc nulls last, d.eingegangen_am desc, d.id desc`,
};

/** IDs der Liste in der Reihenfolge der Sortierung; „Beste Treffer“ gibt es nur mit Suchtext, sonst gilt „neu“ */
function sortedIds(sort: SortOrder, { text, source }: ReturnType<typeof listenQuelle>): SQL {
  if (sort === "treffer" && text) return bestHits(text, source);
  return sql`select d.id ${source} order by ${REIHENFOLGE[sort === "treffer" ? "neu" : sort]}`;
}

/** Ob das Dokument je anders als „frei“ eingeordnet war; dann entsteht beim Löschen ein Antrag (server/loeschung/loeschung.ts) */
export async function vormalsAnders(db: Datenbank, id: string): Promise<boolean> {
  const [z] = await db.execute<{ anders: boolean }>(
    sql`select exists (select 1 from einordnungen where dokument_id = ${id}::uuid and art <> 'frei') as anders`,
  );
  return z?.anders ?? false;
}

/** Eine Seite der Liste, ohne sortierung neueste zuerst; versatz überspringt so viele Einträge (Seiten in server/http/dokumente.ts) */
export async function listen(
  db: Datenbank,
  {
    limit = 50,
    versatz = 0,
    sortierung = "neu",
    ...eingabe
  }: ListenAbfrage & { limit?: number; versatz?: number; sortierung?: SortOrder },
): Promise<Eintrag[]> {
  const abfrage = withMailShortcuts(eingabe);
  const quelle = listenQuelle(abfrage, sortierung);
  // Erst die Seite, dann ihre Angaben: Sonst holt Postgres Tags und Vorschau zu jedem Treffer
  const zeilen = await runWithoutJit<{
    id: string;
    sha256: string;
    groesse: string;
    mime_type: string;
    dateiname: string | null;
    quelle: string;
    eingegangen_am: Date;
    asn: string;
    art: Eintrag["art"];
    frist_bis: string | null;
    titel: string | null;
    tags: Eintrag["tags"];
    dokumenttyp: Eintrag["dokumenttyp"];
    korrespondent: Eintrag["korrespondent"];
    vorschaubild: boolean;
    seiten: number | null;
    ausschnitt: string | null;
  }>(
    db,
    sql`${quelle.hits}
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
           ${ausschnittAus(quelle.text)} as ausschnitt
      from unnest(array(${sortedIds(sortierung, quelle)}
                         limit ${limit} offset ${versatz})) with ordinality as page(id, position)
      join dokumente d on d.id = page.id
      join archivnummern a on a.dokument_id = d.id
      ${latestClassification}
     order by page.position`,
  );
  return [...zeilen].map((z) => ({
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

export async function laden(db: Datenbank, id: string): Promise<Dokument | null> {
  const [d] = await db
    .select({ dokument: dokumente, asn: archivnummern.nummer })
    .from(dokumente)
    .innerJoin(archivnummern, eq(archivnummern.dokumentId, dokumente.id))
    .where(eq(dokumente.id, id));
  return d ? { ...d.dokument, asn: d.asn } : null;
}

export type Befund = Finding;

/**
 * Befunde zu Hash-Kette, Kopf und Siegeln aus Postgres (belegt_integrity_problems) und zum Text der Mails, von dem nur die
 * Prüfsumme versiegelt ist (belegt_mail_text_problems). Die 100 gilt je Abschnitt der Prüfung, damit viele Befunde der
 * einen Art keine andere verdecken. In einem Backup von vor drizzle/0075_mail_texts.sql gibt es die Prüfung des Textes
 * noch nicht. Ob es eines ist, sagt die Hash-Kette, in der die Migration ihr Siegelformat angemeldet hat: Fehlen danach
 * Tabelle, Spalte oder Funktion, ist das ein Befund oder ein Fehler
 */
export async function pruefen(db: Datenbank | Tx): Promise<Befund[]> {
  const [separated] = await db.execute(sql`
    select 1 from audit_log where table_name = 'seal_formats' and new_value ->> 'table_name' = 'mails'
       and new_value -> 'new_fields' @> '[{"feld": "text_sha256"}]' limit 1`);
  const mailTexts = separated
    ? sql`union all select art, tabelle, zeile, seq, befund from belegt_mail_text_problems(100)`
    : sql``;
  const zeilen = await db.execute<{
    art: string;
    tabelle: string;
    zeile: string | null;
    seq: string | null;
    befund: string;
  }>(sql`select art, tabelle, zeile, seq, befund from belegt_integrity_problems(100) ${mailTexts}`);
  return [...zeilen].map((z) => ({ ...z, seq: z.seq === null ? null : Number(z.seq) }));
}

export type Ereignis = Event;

/**
 * Was das Audit-Log zu einem Dokument verzeichnet: seine Zeile, seine Einordnungen und Verlängerungen, Tags, Dokumenttyp, Korrespondent
 * und Feldwerte,
 * Ableitungen in beide Richtungen, das Zurücklegen einer Mail in ein Postfach, Notizen (ohne Text; nicht für Prüfer) und sein Siegel, in der Reihenfolge der Kette
 */
export async function verlauf(
  db: Datenbank,
  id: string,
  {
    notizen = true,
    sicht,
    mailboxes = false,
  }: {
    notizen?: boolean;
    sicht?: Sicht;
    /** In wessen Postfach eine Mail zurückging: nur für den Inhaber mit Sitzung, es kann das einer Blindkopie sein */
    mailboxes?: boolean;
  } = {},
): Promise<{ ereignisse: Ereignis[]; siegel: string | null }> {
  // Genau die Ausdrücke der Indizes audit_log_dokument und audit_log_siegel; any(array(…)) statt in, das innerhalb von or
  // keinen Index nutzt
  const about = (entry: SQL) => sql`coalesce(${entry}.new_value, ${entry}.old_value) ->> 'dokument_id' = ${id}`;
  const ereignisse = await runWithoutJit<{
    seq: string;
    at: Date;
    actor: string | null;
    action: string;
    table_name: string;
    detail: string | null;
    richtung: "aus" | "daraus" | null;
  }>(
    db,
    sql`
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
             when 'zurueckgelegte_mails' then case when ${mailboxes} then concat_ws(', ', a.new_value ->> 'benutzer',
                                                                                 a.new_value ->> 'ordner') end
           end as detail
      from (select a.* from audit_log a
            where (a.table_name = 'dokumente' and a.row_id = ${id})
               or (a.table_name in ('einordnungen', 'verlaengerungen', 'dokument_tags', 'dokument_dokumenttypen',
                                    'dokument_korrespondenten', 'feldwerte') and ${about(sql`a`)})
               or (a.table_name = 'zurueckgelegte_mails' and ${about(sql`a`)} and a.new_value ->> 'ergebnis' = 'abgelegt')
               or (a.table_name = 'ableitungen' and ${id} in (a.new_value ->> 'dokument_id', a.new_value ->> 'quelle_id'))
               or (${notizen} and a.table_name = 'notizen' and ${about(sql`a`)})
               or (${notizen} and a.table_name = 'notiz_widerrufe'
                   and coalesce(a.new_value, a.old_value) ->> 'notiz_id' in (
                     select x.row_id from audit_log x where x.table_name = 'notizen' and ${about(sql`x`)}))
               or (a.table_name = 'seals' and a.new_value ->> 'row_id' = any(array(
                     select ${id} union all select x.id::text from einordnungen x where x.dokument_id = ${id}::uuid)))
             offset 0) a
     -- Eine Ableitung nur, wenn die Sicht auch das andere Dokument sieht; erst hier (offset 0), sonst hält Postgres
     -- schon die Suche für so teuer, dass es dafür alle Einträge ganzer Tabellen liest
     where a.table_name <> 'ableitungen'
        or (a.new_value ->> 'dokument_id' = ${id} and ${sichtBedingung("(a.new_value ->> 'quelle_id')::uuid", sicht, "few")})
        or (a.new_value ->> 'quelle_id' = ${id} and ${sichtBedingung("(a.new_value ->> 'dokument_id')::uuid", sicht, "few")})
     order by a.seq`,
  );
  const [siegel] = await db.execute<{ digest: string }>(
    sql`select digest from seals where table_name = 'dokumente' and row_id = ${id}`,
  );
  return {
    ereignisse: [...ereignisse].map((e) => ({
      seq: Number(e.seq),
      at: new Date(e.at).toISOString(),
      akteur: e.actor,
      aktion: e.action,
      tabelle: e.table_name,
      detail: e.detail,
      ...(e.richtung ? { richtung: e.richtung } : {}),
    })),
    siegel: siegel?.digest ?? null,
  };
}
