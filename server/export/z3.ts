import { createHash, type Hash } from "node:crypto";
import { type BeschriebeneTabelle, beschreibungXml } from "@speicherstadt/gobd-kern/beschreibung";
import { formatPruefwert } from "@speicherstadt/gobd-kern/pruefwert";
import { makeZip } from "client-zip";
import { sql } from "drizzle-orm";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { loadSettings } from "../settings/settings.ts";
import { listen as zeitstempelListen, token as zeitstempelToken } from "../zeitstempel/zeitstempel.ts";
import { hasMailArchive } from "../zugang/sicht.ts";
import { sanitizeNamePart } from "./selection.ts";
import { AUDIT_LOG, auditLogCsv, selectAuditLog } from "./z3-audit.ts";
import { columnNames, csv } from "./z3-csv.ts";
import { DELIVERIES, deliveryRows, MAILS, mailRows } from "./z3-mails.ts";
import { FIELDS, fieldRows, TAGS, tagRows } from "./z3-organization.ts";

/**
 * Datenträgerüberlassung (Z3, GoBD Rz. 167): ein ZIP mit den Originalen und je einer CSV für Dokumente, Mails,
 * Zustellungen, Tags, eigene Felder und Audit-Log, beschrieben in einer index.xml nach dem Beschreibungsstandard. Ein
 * Dokument gehört zum Zeitraum, wenn seine neueste Einordnung in ihn fällt, sonst sein Eingang. Gelöschte fehlen; ihr
 * Nachweis steht im Audit-Log.
 */

export interface ExportDateRange {
  von: string;
  bis: string;
}

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Reicht Text als Bytes weiter und rechnet dabei seinen Hash mit */
async function* hashed(parts: Iterable<string> | AsyncIterable<string>, hash: Hash): AsyncGenerator<Uint8Array> {
  for await (const part of parts) {
    const bytes = new TextEncoder().encode(part);
    hash.update(bytes);
    yield bytes;
  }
}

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
  has_archive: boolean;
  asn: string;
  dokumenttyp: string | null;
  tags: string | null;
};

async function loadDocumentsInRange({ db }: Umgebung, { von, bis }: ExportDateRange): Promise<DocumentRow[]> {
  return [
    ...(await db.execute<DocumentRow>(sql`
    select d.id, d.dateiname, d.mime_type, d.groesse, d.sha256, d.eingegangen_am, d.quelle,
           e.art, e.entstanden::text as entstanden, e.frist_bis::text as frist_bis, e.titel, e.korrespondent,
           a.nummer as asn, ${hasMailArchive("d.id")} as has_archive,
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

/** Zeilen für dokumente.csv */
const documentRows = (documents: DocumentRow[], paths: Map<string, string>) =>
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
  ]);

/** Zeile in nicht-enthalten.txt: die Archivnummer, unter der der Inhaber das Dokument findet, und warum es fehlt */
const withheldLine = (d: DocumentRow) =>
  `ASN ${d.asn}, ${sanitizeNamePart(d.dateiname ?? "") || d.id}: ganzes Mailarchiv (PST, OST, MBOX) oder Mail mit einem solchen im Anhang; der Inhaber gibt die Datei bei Bedarf heraus\n`;

/** Der Stand der Kette: letzte Nummer und Hash; null, solange das Audit-Log leer ist */
async function loadChainHead({ db }: Umgebung): Promise<{ seq: number; hash: string } | null> {
  const [head] = await db.execute<{ seq: string; hash: string }>(
    sql`select seq, encode(hash, 'hex') as hash from audit_chain where id = 1`,
  );
  return head ? { seq: Number(head.seq), hash: head.hash } : null;
}

interface ExportScope {
  /**
   * Prüferzugang: im Protokoll nur Einträge zu Dokumenten des Zeitraums, keine Sperren, Regeln oder Zugänge, und statt
   * ganzer Mailarchive ein Hinweis (nicht-enthalten.txt)
   */
  onlyPeriodDocuments?: boolean;
  /** In welches Postfach eine Mail zurückging: nur für den Inhaber mit Sitzung */
  mailboxes?: boolean;
  /** Bekommt Dokumente, bevor ihr Inhalt hinausgeht; scheitert das, gibt es keinen Export, oder er bricht ab */
  onDocuments?: (ids: string[]) => Promise<void>;
}

/**
 * Baut das ZIP als Stream: Jedes Original wird erst gelesen, wenn das ZIP bei ihm ankommt, und nach seinem Hash
 * geprüft (der Speicher lehnt eine veränderte Datei ab). Fehlt eine Datei oder passt sie nicht, bricht der Export ab,
 * statt ein unvollständiges Archiv als vollständig auszugeben. Wessen Inhalt schon in den Tabellen steht, meldet
 * onDocuments, bevor der Strom beginnt, die übrigen Dokumente je Datei; jedes einmal.
 */
export async function exportZ3(
  environment: Umgebung,
  dateRange: ExportDateRange,
  { onlyPeriodDocuments = false, mailboxes = false, onDocuments = async () => {} }: ExportScope = {},
): Promise<ReadableStream<Uint8Array>> {
  const documents = await loadDocumentsInRange(environment, dateRange);
  const ids = documents.map((d) => d.id);
  const companySettings = await loadSettings(environment.db);
  const timestamps = await zeitstempelListen(environment.db);
  // Dem Prüfer fehlen die Dateien, die er auch sonst nicht bekommt; ihre Zeile bleibt, ohne Pfad
  const withheld = documents.filter((d) => onlyPeriodDocuments && d.has_archive);
  const included = documents.filter((d) => !(onlyPeriodDocuments && d.has_archive));
  const paths = new Map(
    included.map((d) => [d.id, `dokumente/${d.id}/${safeFileName(d.dateiname, d.sha256)}`] as const),
  );
  const mails = await mailRows(environment.db, ids);
  const deliveries = await deliveryRows(environment.db, ids);
  const fieldValues = await fieldRows(environment.db, ids);
  // Das Protokoll reicht genau bis zum Prüfwert, auch wenn während des Exports neue Einträge dazukommen
  const head = await loadChainHead(environment);
  const auditBlocks = await selectAuditLog(environment.db, dateRange, { until: head?.seq ?? 0, onlyPeriodDocuments });
  const inTables = new Set([
    ...mails.map(([id]) => id!),
    ...deliveries.map(([, id]) => id!),
    ...fieldValues.map(([id]) => String(id)),
    ...auditBlocks.flatMap((b) => b.documents),
  ]);
  const files: { name: string; content: string | AsyncIterable<string> }[] = [
    {
      name: DOCUMENTS.path,
      content: csv(columnNames(DOCUMENTS), documentRows(documents, paths)),
    },
    { name: MAILS.path, content: csv(columnNames(MAILS), mails) },
    { name: DELIVERIES.path, content: csv(columnNames(DELIVERIES), deliveries) },
    { name: TAGS.path, content: csv(columnNames(TAGS), await tagRows(environment.db, ids)) },
    { name: FIELDS.path, content: csv(columnNames(FIELDS), fieldValues) },
    { name: AUDIT_LOG.path, content: auditLogCsv(environment.db, auditBlocks, { mailboxes }) },
    {
      name: "index.xml",
      content: beschreibungXml({
        lieferant: {
          name: companySettings.firma || "Belegt",
          ort: companySettings.anschrift,
          kommentar: `Zeitraum ${dateRange.von} bis ${dateRange.bis}`,
        },
        medium: `Belegt ${dateRange.von} bis ${dateRange.bis}`,
        tabellen: [DOCUMENTS, MAILS, DELIVERIES, TAGS, FIELDS, AUDIT_LOG],
      }),
    },
    ...(withheld.length ? [{ name: "nicht-enthalten.txt", content: withheld.map(withheldLine).join("") }] : []),
    { name: "pruefwert.txt", content: head ? `${formatPruefwert(head)}\n` : "Das Audit-Log ist leer.\n" },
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

  // Vor dem ersten Byte: Mit den Tabellen gehen Texte hinaus, auch von Mails, deren Dokument nicht im Zeitraum liegt
  await onDocuments([...inTables]);

  const checksums: string[] = [];
  async function* entries() {
    for (const d of files) {
      const hash = createHash("sha256");
      yield {
        name: d.name,
        input: hashed(typeof d.content === "string" ? [d.content] : d.content, hash),
        lastModified: new Date(),
      };
      // Erst wenn das ZIP die Datei ganz gelesen hat, steht ihr Hash fest
      checksums.push(`${hash.digest("hex")}  ${d.name}`);
    }
    // Zeitstempel über die Kette: wer sie prüft, braucht das Token und das Zertifikat des Dienstes
    for (const z of timestamps) {
      const t = await zeitstempelToken(environment.db, z.id);
      if (!t) continue;
      const bytes = new Uint8Array(t.token);
      checksums.push(`${sha256Hex(bytes)}  zeitstempel/${z.seq}.tst`);
      yield { name: `zeitstempel/${z.seq}.tst`, input: bytes, lastModified: z.zeit };
    }
    for (const d of included) {
      const bytes = await environment.speicher.laden(d.sha256);
      const name = paths.get(d.id)!;
      // Der Hash steht schon versiegelt in der Datenbank; laden hat ihn eben geprüft
      checksums.push(`${d.sha256}  ${name}`);
      if (!inTables.has(d.id)) await onDocuments([d.id]);
      yield { name, input: new Uint8Array(bytes), lastModified: new Date(d.eingegangen_am) };
    }
    yield { name: "pruefsummen.sha256", input: `${checksums.join("\n")}\n`, lastModified: new Date() };
  }
  return makeZip(entries(), { buffersAreUTF8: true });
}
