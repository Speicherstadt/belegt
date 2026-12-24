import { type BeschriebeneTabelle, beschreibungXml } from "@speicherstadt/gobd-kern/beschreibung";
import { formatPruefwert } from "@speicherstadt/gobd-kern/pruefwert";
import { makeZip } from "client-zip";
import { sql } from "drizzle-orm";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { loadSettings } from "../settings/settings.ts";
import { listen as zeitstempelListen, token as zeitstempelToken } from "../zeitstempel/zeitstempel.ts";
import { FIELDS, fieldRows, ORGANIZATION_AUDIT_TABLES, TAGS, tagRows } from "./z3-organization.ts";

/**
 * Datenträgerüberlassung (Z3, GoBD Rz. 167): ein ZIP mit den Originalen und je einer CSV für Dokumente, Mails, Tags,
 * eigene Felder und Audit-Log, beschrieben in einer index.xml nach dem Beschreibungsstandard. Ein Dokument gehört zum Zeitraum, wenn
 * seine neueste Einordnung in ihn fällt, sonst sein Eingang. Gelöschte fehlen; ihr Nachweis steht im Audit-Log.
 */

export interface ExportDateRange {
  von: string;
  bis: string;
}

const BOM = "﻿";
const LINE_ENDING = "\r\n";

/** RFC 4180 mit Semikolon: Felder mit Trenner, Anführungszeichen oder Umbruch kommen in Anführungszeichen */
const csvField = (value: string | number | null | undefined): string => {
  const text = value == null ? "" : String(value);
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const columnNames = (t: BeschriebeneTabelle) => t.spalten.map((s) => s.name);

export const csv = (header: string[], rows: (string | number | null)[][]): string =>
  BOM + [header, ...rows].map((z) => z.map(csvField).join(";")).join(LINE_ENDING) + LINE_ENDING;

const sha256Hex = async (text: string | Uint8Array): Promise<string> => {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))).toString("hex");
};

/** Name im ZIP: ohne Verzeichnisse und Steuerzeichen, damit kein Eintrag aus seinem Ordner herausführt */
const safeFileName = (name: string | null, fallback: string): string => {
  const sanitized = (name ?? "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: gerade die Steuerzeichen sollen weg
    .replace(/[\u0000-\u001F\u007F/\\]/g, "_")
    .replace(/^\.+/, "_")
    .trim();
  return sanitized || fallback;
};

/*
 * Zwei Spalten für den Korrespondenten: „Korrespondent“ ist der Text der versiegelten Einordnung, so wie er beim
 * Einordnen festgehalten wurde; das ist die Aussage, die der Prüfer nachvollziehen muss, und sie ändert sich nie.
 * „Korrespondent (Liste)“ ist der heutige Name aus der Liste, unter dem das Archiv das Dokument zeigt und filtert; jede
 * Umbenennung, Zusammenführung und Zuordnung steht im Protokoll (korrespondenten, dokument_korrespondenten).
 */
const DOCUMENTS: BeschriebeneTabelle = {
  path: "dokumente.csv",
  name: "Dokumente",
  beschreibung: "Archivierte Originale mit Einordnung und Aufbewahrungsfrist",
  spalten: [
    { name: "ID", typ: { art: "text" } },
    { name: "Dateiname", typ: { art: "text" } },
    { name: "Typ", typ: { art: "text" } },
    { name: "Größe", typ: { art: "zahl", nachkommastellen: 0 } },
    { name: "SHA-256", typ: { art: "text" } },
    { name: "Eingang", typ: { art: "text" } },
    { name: "Quelle", typ: { art: "text" } },
    { name: "Art", typ: { art: "text" } },
    { name: "Entstanden", typ: { art: "datum" } },
    { name: "Aufbewahren bis", typ: { art: "datum" } },
    { name: "Titel", typ: { art: "text" } },
    { name: "Korrespondent", typ: { art: "text" } },
    { name: "Pfad", typ: { art: "text" } },
    { name: "ASN", typ: { art: "zahl", nachkommastellen: 0 } },
    { name: "Dokumenttyp", typ: { art: "text" } },
    { name: "Tags", typ: { art: "text" } },
    { name: "Korrespondent (Liste)", typ: { art: "text" } },
  ],
};

const MAILS: BeschriebeneTabelle = {
  path: "mails.csv",
  name: "Mails",
  beschreibung: "Kopf der archivierten Mails; das Original steht als .eml unter dem Pfad des Dokuments",
  spalten: ["Dokument-ID", "Message-ID", "Antwort auf", "Von", "An", "Betreff", "Gesendet"].map((name) => ({
    name,
    typ: { art: "text" as const },
  })),
};

const AUDIT_LOG: BeschriebeneTabelle = {
  path: "protokoll.csv",
  name: "Protokoll",
  beschreibung:
    "Audit-Log des Zeitraums: jeder Eintrag mit dem Hash seines Vorgängers und seinem eigenen (SHA-256); der Text gelöschter Mails ist ersetzt",
  spalten: [
    { name: "Nr", typ: { art: "zahl", nachkommastellen: 0 } },
    ...["Zeitpunkt", "Akteur", "Tabelle", "Zeile", "Aktion", "Neuer Wert", "Hash Vorgänger", "Hash"].map((name) => ({
      name,
      typ: { art: "text" as const },
    })),
  ],
};

type DocumentRow = {
  id: string;
  dateiname: string | null;
  mime_type: string;
  groesse: string;
  sha256: string;
  eingegangen_am: Date;
  quelle: string;
  art: string | null;
  entstanden: string | null;
  frist_bis: string | null;
  titel: string | null;
  korrespondent: string | null;
  korrespondent_liste: string | null;
  asn: string;
  dokumenttyp: string | null;
  tags: string | null;
};

async function loadDocumentsInRange({ db }: Umgebung, { von, bis }: ExportDateRange): Promise<DocumentRow[]> {
  return [
    ...(await db.execute<DocumentRow>(sql`
    select d.id, d.dateiname, d.mime_type, d.groesse, d.sha256, d.eingegangen_am, d.quelle,
           e.art, e.entstanden::text as entstanden, e.frist_bis::text as frist_bis, e.titel, e.korrespondent,
           a.nummer as asn,
           (select k.name from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
             where dk.dokument_id = d.id) as korrespondent_liste,
           (select ty.name from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
             where dd.dokument_id = d.id) as dokumenttyp,
           (select string_agg(t.name, ', ' order by lower(t.name)) from dokument_tags dt join tags t on t.id = dt.tag_id
             where dt.dokument_id = d.id) as tags
      from dokumente d
      join archivnummern a on a.dokument_id = d.id
      left join lateral (select * from einordnungen x where x.dokument_id = d.id
                          order by x.erstellt_am desc, x.id desc limit 1) e on true
     where coalesce(e.entstanden, (d.eingegangen_am at time zone 'Europe/Berlin')::date) between ${von}::date and ${bis}::date
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am, d.id`)),
  ];
}

async function mailsCsv({ db }: Umgebung, ids: string[]): Promise<string> {
  const rows = ids.length
    ? await db.execute<{
        dokument_id: string;
        message_id: string | null;
        antwort_auf: string | null;
        von: string | null;
        an: string[];
        betreff: string;
        gesendet_am: Date | null;
      }>(sql`
    select dokument_id, message_id, antwort_auf, von, an, betreff, gesendet_am from mails
     where dokument_id = any(array[${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `,
     )}]::uuid[])
     order by gesendet_am nulls last, dokument_id`)
    : [];
  return csv(
    MAILS.spalten.map((s) => s.name),
    [...rows].map((m) => [
      m.dokument_id,
      m.message_id,
      m.antwort_auf,
      m.von,
      m.an.join(", "),
      m.betreff,
      m.gesendet_am ? new Date(m.gesendet_am).toISOString() : null,
    ]),
  );
}

/**
 * Die Zeilen, deren Einträge im Audit-Log zu Dokumenten des Zeitraums gehören: die Dokumente selbst (auch gelöschte,
 * damit ihr Löschnachweis bleibt), ihre Archivnummern, Einordnungen, Löschungen, Mails und Anhänge zwischen zwei
 * solchen Dokumenten.
 * Tags, Dokumenttyp und Feldwerte kommen über ihre dokument_id dazu (scopedOrganization), auch entfernte.
 */
const scopedDocumentRows = ({ von, bis }: ExportDateRange) => sql`
    with dok as (select d.id from dokumente d where belegt_dokument_tag(d.id) between ${von}::date and ${bis}::date)
    select id::text from dok
    union all select x.id::text from archivnummern x where x.dokument_id in (select id from dok)
    union all select x.id::text from einordnungen x where x.dokument_id in (select id from dok)
    union all select x.id::text from loeschungen x where x.dokument_id in (select id from dok)
    union all select x.id::text from mails x where x.dokument_id in (select id from dok)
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

/** Die neue Zeile eines Eintrags; der Text einer gelöschten Mail ist ersetzt, auch wenn der Hash dann nicht nachrechenbar ist */
const auditValue = sql`
    case when table_name = 'mails' and exists (select 1 from loeschungen l
                where l.dokument_id::text = new_value ->> 'dokument_id' and l.bestaetigt_am is not null)
         then jsonb_set(new_value, '{text}', '"[mit der Löschung entfernt]"')
         else new_value end`;

async function auditLogCsv(
  { db }: Umgebung,
  { von, bis }: ExportDateRange,
  onlyPeriodDocuments: boolean,
): Promise<string> {
  const rows = await db.execute<{
    seq: string;
    at: Date;
    actor: string | null;
    table_name: string;
    row_id: string | null;
    action: string;
    new_value: unknown;
    prev_hash: string;
    row_hash: string;
  }>(sql`
    select seq, at, actor, table_name, row_id, action, ${auditValue} as new_value,
           encode(prev_hash, 'hex') as prev_hash, encode(row_hash, 'hex') as row_hash
      from audit_log
     where (at at time zone 'Europe/Berlin')::date between ${von}::date and ${bis}::date
       ${
         onlyPeriodDocuments
           ? sql`and ((table_name in ('dokumente', 'archivnummern', 'einordnungen', 'loeschungen', 'mails', 'mail_anhaenge', 'mail_verweise')
                       and row_id in (${scopedDocumentRows({ von, bis })}))
                   or (table_name = 'seals' and new_value ->> 'row_id' in (${scopedDocumentRows({ von, bis })}))
                   or (table_name = 'korrespondenten' and row_id in (${scopedCorrespondents({ von, bis })}))
                   or ${scopedOrganization({ von, bis })})`
           : sql``
       }
     order by seq`);
  return csv(
    AUDIT_LOG.spalten.map((s) => s.name),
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

async function auditCheckValue({ db }: Umgebung): Promise<string> {
  const [head] = await db.execute<{ seq: string; hash: string }>(
    sql`select seq, encode(hash, 'hex') as hash from audit_chain where id = 1`,
  );
  return head ? `${formatPruefwert({ seq: Number(head.seq), hash: head.hash })}\n` : "Das Audit-Log ist leer.\n";
}

/**
 * Baut das ZIP als Stream: Jedes Original wird erst gelesen, wenn das ZIP bei ihm ankommt, und nach seinem Hash
 * geprüft (der Speicher lehnt eine veränderte Datei ab). Fehlt eine Datei oder passt sie nicht, bricht der Export ab,
 * statt ein unvollständiges Archiv als vollständig auszugeben.
 */
export async function exportZ3(
  environment: Umgebung,
  dateRange: ExportDateRange,
  /** Prüferzugang: im Protokoll nur Einträge zu Dokumenten des Zeitraums, keine Sperren, Regeln oder Zugänge */
  { onlyPeriodDocuments = false }: { onlyPeriodDocuments?: boolean } = {},
): Promise<ReadableStream<Uint8Array>> {
  const documents = await loadDocumentsInRange(environment, dateRange);
  const ids = documents.map((d) => d.id);
  const companySettings = await loadSettings(environment.db);
  const timestamps = await zeitstempelListen(environment.db);
  const paths = new Map(
    documents.map((d) => [d.id, `dokumente/${d.id}/${safeFileName(d.dateiname, d.sha256)}`] as const),
  );
  const files: { name: string; content: string }[] = [
    {
      name: DOCUMENTS.path,
      content: csv(
        DOCUMENTS.spalten.map((s) => s.name),
        documents.map((d) => [
          d.id,
          d.dateiname,
          d.mime_type,
          Number(d.groesse),
          d.sha256,
          new Date(d.eingegangen_am).toISOString(),
          d.quelle,
          d.art,
          d.entstanden,
          d.frist_bis,
          d.titel,
          d.korrespondent,
          paths.get(d.id) ?? null,
          Number(d.asn),
          d.dokumenttyp,
          d.tags,
          d.korrespondent_liste,
        ]),
      ),
    },
    {
      name: MAILS.path,
      content: await mailsCsv(environment, ids),
    },
    { name: TAGS.path, content: csv(columnNames(TAGS), await tagRows(environment.db, ids)) },
    { name: FIELDS.path, content: csv(columnNames(FIELDS), await fieldRows(environment.db, ids)) },
    { name: AUDIT_LOG.path, content: await auditLogCsv(environment, dateRange, onlyPeriodDocuments) },
    {
      name: "index.xml",
      content: beschreibungXml({
        lieferant: {
          name: companySettings.firma || "Belegt",
          ort: companySettings.anschrift,
          kommentar: `Zeitraum ${dateRange.von} bis ${dateRange.bis}`,
        },
        medium: `Belegt ${dateRange.von} bis ${dateRange.bis}`,
        tabellen: [DOCUMENTS, MAILS, TAGS, FIELDS, AUDIT_LOG],
      }),
    },
    { name: "pruefwert.txt", content: await auditCheckValue(environment) },
    {
      name: "zeitstempel.csv",
      content: csv(
        ["Nr", "Hash", "Zeit", "Dienst", "Seriennummer", "Datei"],
        timestamps.map((z) => [
          z.seq,
          z.hash,
          z.zeit.toISOString(),
          z.dienst,
          z.seriennummer,
          `zeitstempel/${z.seq}.tst`,
        ]),
      ),
    },
  ];

  const checksums: string[] = [];
  async function* entries() {
    for (const d of files) {
      checksums.push(`${await sha256Hex(d.content)}  ${d.name}`);
      yield { name: d.name, input: d.content, lastModified: new Date() };
    }
    // Zeitstempel über die Kette: wer sie prüft, braucht das Token und das Zertifikat des Dienstes
    for (const z of timestamps) {
      const t = await zeitstempelToken(environment.db, z.id);
      if (!t) continue;
      const bytes = new Uint8Array(t.token);
      checksums.push(`${await sha256Hex(bytes)}  zeitstempel/${z.seq}.tst`);
      yield { name: `zeitstempel/${z.seq}.tst`, input: bytes, lastModified: z.zeit };
    }
    for (const d of documents) {
      const bytes = await environment.speicher.laden(d.sha256);
      const name = paths.get(d.id)!;
      // Der Hash steht schon versiegelt in der Datenbank; laden hat ihn eben geprüft
      checksums.push(`${d.sha256}  ${name}`);
      yield { name, input: new Uint8Array(bytes), lastModified: new Date(d.eingegangen_am) };
    }
    yield { name: "pruefsummen.sha256", input: `${checksums.join("\n")}\n`, lastModified: new Date() };
  }
  return makeZip(entries(), { buffersAreUTF8: true });
}
