import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FieldType } from "../../shared/organization.ts";
import { classifyInTransaction } from "../classification/classification.ts";
import { correspondentByName, setCorrespondent } from "../classification/set-correspondent.ts";
import { type Transaction, withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import {
  documentDocumentTypesTable,
  fieldsTable,
  fieldValuesTable,
  importEntriesTable,
  importMappingsTable,
  notesTable,
} from "../db/schema.ts";
import { type DocumentEnvironment, insertDocument } from "../documents/documents.ts";
import { documentTypeByName, encodeFieldValue } from "../organization/catalog.ts";
import { keepFiles } from "../storage/file-locks.ts";
import {
  type FieldMapping,
  formatImportedNote,
  formatUnmappedFieldsNote,
  mapField,
  mapFieldValue,
  matchesChecksum,
  type PaperlessField,
  parsePaperlessDate,
} from "./field-mapping.ts";

/*
 * Gemeinsamer Kern für Import über die API und aus einem Export: ein Dokument aus Paperless-ngx mit seinem Original
 * aufnehmen. Die Prüfsumme aus Paperless-ngx muss zum Original passen, sonst kommt es nicht ins Archiv. Liegt dasselbe
 * Original (SHA-256) schon im Archiv, wird es nur verknüpft. Sonst entstehen Dokument (Quelle „import“), Tags,
 * Dokumenttyp, Korrespondent, Feldwerte, Notizen und, wenn eine Zuordnung passt, die Einordnung in einer Transaktion mit dem Akteur
 * import:paperless, zusammen mit dem Ergebnis in import_eintraege. Ein abgebrochener Lauf hinterlässt so nie ein
 * Dokument ohne Ergebnis.
 */

export const IMPORT_ACTOR = "import:paperless";

/** Name des Feldes für die Archivnummer aus Paperless-ngx; Belegt vergibt eine eigene */
export const ASN_FIELD = "Paperless-ASN";

/** Ein Dokument aus Paperless-ngx, wie API und Export es liefern, mit Namen statt IDs */
export interface PaperlessDocument {
  id: number;
  title: string | null;
  correspondent: string | null;
  documentType: string | null;
  tags: string[];
  created: string | null;
  asn: number | null;
  originalFileName: string | null;
  /** MD5 (ältere Versionen) oder SHA-256 des Originals */
  checksum: string | null;
  notes: { text: string; author: string | null; created: string | null }[];
  fields: { fieldId: number; value: unknown }[];
}

type Art = (typeof importMappingsTable.$inferSelect)["zielArt"];

interface TargetField {
  id: string;
  typ: FieldType;
  optionen: string[];
}

/** Was ein Lauf einmal vorbereitet: die eigenen Felder in Belegt und die Zuordnungen zu einer Art */
export interface PreparedImport {
  fields: Map<number, { paperless: PaperlessField; target: TargetField | null }>;
  mappings: { art: "dokumenttyp" | "tag"; name: string; zielArt: Art }[];
  warnings: string[];
}

/**
 * Das Feld in Belegt für ein Paperless-Feld: per Namen (ohne Groß- und Kleinschreibung), angelegt, wenn es fehlt.
 * Hat ein vorhandenes Feld einen anderen Typ, nimmt es „Name (Paperless-ngx)“; passt auch das nicht, null. Einer
 * Auswahl fügt es fehlende Optionen hinzu.
 */
async function findOrCreateField(tx: Transaction, name: string, a: FieldMapping): Promise<TargetField | null> {
  const baseName = name.trim().slice(0, 85) || "Feld";
  for (const candidate of [name.trim().slice(0, 100) || "Feld", `${baseName} (Paperless-ngx)`]) {
    const [existing] = await tx.select().from(fieldsTable).where(sql`lower(${fieldsTable.name}) = lower(${candidate})`);
    if (!existing) {
      const [created] = await tx
        .insert(fieldsTable)
        .values({ name: candidate, typ: a.type, optionen: a.options })
        .returning();
      return { id: created!.id, typ: a.type, optionen: a.options };
    }
    if (existing.typ !== a.type) continue;
    if (a.type !== "auswahl") return { id: existing.id, typ: a.type, optionen: [] };
    const known = new Set(existing.optionen.map((o) => o.toLowerCase()));
    const options = [...existing.optionen, ...a.options.filter((o) => !known.has(o.toLowerCase()))];
    if (options.length > 50) continue;
    if (options.length !== existing.optionen.length)
      await tx.update(fieldsTable).set({ optionen: options }).where(eq(fieldsTable.id, existing.id));
    return { id: existing.id, typ: "auswahl", optionen: options };
  }
  return null;
}

/** Legt die Felder eines Laufs an oder ordnet sie per Namen zu und lädt die Zuordnungen zu einer Art */
export async function prepareImport(db: Database, paperlessFields: PaperlessField[]): Promise<PreparedImport> {
  const warnings: string[] = [];
  const mappedFields = await withActor(db, IMPORT_ACTOR, async (tx) => {
    const m: PreparedImport["fields"] = new Map();
    for (const f of paperlessFields) {
      const a = mapField(f);
      if (a.warning) warnings.push(a.warning);
      const target = await findOrCreateField(tx, f.name, a);
      if (!target)
        warnings.push(`Feld „${f.name}“: Es gibt schon Felder dieses Namens mit anderem Typ, Werte als Notiz`);
      m.set(f.id, { paperless: f, target: target });
    }
    return m;
  });
  const mappings = await db
    .select({ art: importMappingsTable.art, name: importMappingsTable.name, zielArt: importMappingsTable.zielArt })
    .from(importMappingsTable)
    .orderBy(asc(importMappingsTable.erstelltAm));
  return { fields: mappedFields, mappings, warnings };
}

/** Die Art aus der ersten passenden Zuordnung: zuerst der Dokumenttyp, dann die Tags */
export function retentionKindFor(
  v: Pick<PreparedImport, "mappings">,
  d: Pick<PaperlessDocument, "documentType" | "tags">,
) {
  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const type = d.documentType;
  const typeMapping = type ? v.mappings.find((z) => z.art === "dokumenttyp" && sameName(z.name, type)) : undefined;
  if (typeMapping) return typeMapping.zielArt;
  return v.mappings.find((z) => z.art === "tag" && d.tags.some((t) => sameName(z.name, t)))?.zielArt ?? null;
}

export type ImportOutcome =
  | { ergebnis: "uebernommen" | "doppelt"; dokumentId: string }
  | { ergebnis: "fehler"; grund: string };

/** Vorschlag für die Einordnung aus Paperless-ngx, wie er in import_eintraege steht */
const buildSuggestion = (d: PaperlessDocument) => ({
  titel: d.title?.trim().slice(0, 300) || null,
  korrespondent: d.correspondent?.trim().slice(0, 300) || null,
  entstanden: parsePaperlessDate(d.created),
});

/** Hält einen Fehler zu einem Dokument fest; ein zweites Mal im selben Lauf ändert nichts */
export async function recordImportError(
  db: Database,
  importId: string,
  d: Pick<PaperlessDocument, "id" | "checksum"> & Partial<PaperlessDocument>,
  reason: string,
): Promise<ImportOutcome> {
  const g = reason.slice(0, 1000);
  await withActor(db, IMPORT_ACTOR, (tx) =>
    tx
      .insert(importEntriesTable)
      .values({
        importId,
        paperlessId: d.id,
        ergebnis: "fehler",
        grund: g,
        pruefsumme: d.checksum,
        titel: d.title?.slice(0, 300) ?? null,
      })
      .onConflictDoNothing(),
  );
  return { ergebnis: "fehler", grund: g };
}

/**
 * Meldung eines Fehlers für Lauf und Ergebnis (beides bleibt, das Ergebnis versiegelt): die eines Triggers oder eine
 * eigene, bei anderen Fehlern der Datenbank nur ihr Code. Deren Meldung nennt die Anfrage mit allen Parametern, also
 * Titel, Notizen und Feldwerte, die mit einer Löschung des Dokuments gehen sollen.
 */
export function importErrorMessage(err: unknown): string {
  type Pg = { code?: unknown; severity?: unknown; message?: string };
  const e = err as Pg & { cause?: Pg };
  // Fehler von Postgres haben severity, auch eingepackt in den Fehler von Drizzle (cause)
  const pg = e?.severity ? e : e?.cause?.severity ? e.cause : null;
  if (pg?.code === "23514") return String(pg.message ?? "Nicht erlaubt").slice(0, 1000);
  if (pg) return `Die Datenbank lehnt ab (${String(pg.code)})`;
  if (err instanceof Error && !/^Failed query/.test(err.message)) return err.message.slice(0, 1000);
  return "Die Datenbank lehnt ab";
}

/** Ein Dokument, das nicht gelöscht ist, mit diesem Original; das älteste */
async function findArchivedDocument(db: Database, sha256: string): Promise<string | null> {
  const [d] = await db.execute<{ id: string }>(sql`
    select d.id from dokumente d
     where d.sha256 = ${sha256}
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am, d.id limit 1`);
  return d?.id ?? null;
}

/** Feldwerte, Archivnummer aus Paperless-ngx und Notizen eines neuen Dokuments; was in kein Feld passt, als Notiz */
async function applyOrganization(tx: Transaction, documentId: string, v: PreparedImport, d: PaperlessDocument) {
  const unmapped: string[] = [];
  const setValue = (ex: Transaction, field: TargetField, value: unknown) =>
    ex.insert(fieldValuesTable).values({ dokumentId: documentId, feldId: field.id, ...encodeFieldValue(field, value) });
  for (const { fieldId, value } of d.fields) {
    const f = v.fields.get(fieldId);
    if (!f) continue;
    const a = mapFieldValue(f.paperless, f.target?.typ ?? "text", value);
    if (!a) continue;
    if ("note" in a || !f.target) {
      unmapped.push("note" in a ? a.note : `${f.paperless.name}: ${String(a.value)}`);
      continue;
    }
    try {
      // Ein eigener Savepoint: Ein Wert, den Postgres ablehnt, soll das Dokument nicht verhindern
      await tx.transaction((sp) => setValue(sp as Transaction, f.target!, a.value));
    } catch {
      unmapped.push(`${f.paperless.name}: ${String(a.value)}`);
    }
  }
  if (d.asn !== null) {
    const asn = await findOrCreateField(tx, ASN_FIELD, { type: "zahl", options: [], warning: null });
    if (asn) await setValue(tx, asn, d.asn);
    else unmapped.push(`${ASN_FIELD}: ${d.asn}`);
  }
  const notesToSave = [
    ...d.notes.filter((n) => n.text.trim()).map((n) => formatImportedNote(n.text, n.author, n.created)),
    ...[formatUnmappedFieldsNote(unmapped)].filter((t): t is string => t !== null),
  ];
  for (const text of notesToSave)
    await tx.insert(notesTable).values({ dokumentId: documentId, text, erstelltVon: IMPORT_ACTOR });
}

/**
 * Nimmt ein Dokument aus Paperless-ngx auf (siehe oben). Wirft nur, wenn Datenbank oder Speicher ausfallen; ein Fehler
 * am Dokument selbst steht im Ergebnis und in import_eintraege.
 */
export async function importDocument(
  environment: DocumentEnvironment,
  importId: string,
  v: PreparedImport,
  d: PaperlessDocument,
  bytes: Uint8Array,
): Promise<ImportOutcome> {
  const { db } = environment;
  if (!d.checksum) return recordImportError(db, importId, d, "Paperless-ngx nennt keine Prüfsumme");
  if (!matchesChecksum(bytes, d.checksum))
    return recordImportError(db, importId, d, "Prüfsumme passt nicht zum geladenen Original");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const v0 = buildSuggestion(d);
  const existingDocumentId = await findArchivedDocument(db, sha256);
  if (existingDocumentId) {
    await withActor(db, IMPORT_ACTOR, (tx) =>
      tx.insert(importEntriesTable).values({
        importId,
        paperlessId: d.id,
        ergebnis: "doppelt",
        dokumentId: existingDocumentId,
        pruefsumme: d.checksum,
        sha256,
        ...v0,
      }),
    );
    return { ergebnis: "doppelt", dokumentId: existingDocumentId };
  }
  await environment.speicher.speichern(bytes);
  const id = await withActor(db, IMPORT_ACTOR, async (tx): Promise<string> => {
    await keepFiles(tx, environment.speicher, [{ sha256, bytes }]);
    const document = await insertDocument(tx, sha256, {
      bytes,
      fileName: d.originalFileName,
      source: "import",
      tags: d.tags,
    });
    if (d.documentType?.trim()) {
      const type = await documentTypeByName(tx, d.documentType);
      await tx.insert(documentDocumentTypesTable).values({ dokumentId: document.id, dokumenttypId: type.id });
    }
    // Korrespondent aus Paperless-ngx in die Liste (vorhandene Schreibweise ohne Groß- und Kleinschreibung) und zum Dokument
    if (v0.korrespondent) await setCorrespondent(tx, document.id, (await correspondentByName(tx, v0.korrespondent)).id);
    await applyOrganization(tx, document.id, v, d);
    const retentionKind = retentionKindFor(v, d);
    if (retentionKind) {
      const [ingestDate] = await tx.execute<{ tag: string }>(
        sql`select (now() at time zone 'Europe/Berlin')::date::text as tag`,
      );
      await classifyInTransaction(tx, document.id, {
        art: retentionKind,
        entstanden: v0.entstanden ?? ingestDate!.tag,
        titel: v0.titel ?? undefined,
        korrespondent: v0.korrespondent ?? undefined,
      });
    }
    await tx.insert(importEntriesTable).values({
      importId,
      paperlessId: d.id,
      ergebnis: "uebernommen",
      dokumentId: document.id,
      pruefsumme: d.checksum,
      sha256,
      ...v0,
    });
    return document.id;
  }).catch((err: Error) => err);
  // Lehnt Postgres das Dokument ab (etwa einen Namen, der nicht passt), ist nichts davon gespeichert: ein Fehler am
  // Dokument. Ist die Datenbank weg, scheitert auch das Festhalten, und der Lauf endet
  if (id instanceof Error) return recordImportError(db, importId, d, `Nicht aufgenommen: ${importErrorMessage(id)}`);
  return { ergebnis: "uebernommen", dokumentId: id };
}

/** Paperless-IDs, die ein Lauf überspringt: schon in diesem Lauf, und bei der API in früheren Läufen derselben Quelle */
export async function loadCompletedDocumentIds(db: Database, importId: string): Promise<Set<number>> {
  const rows = await db.execute<{ paperless_id: number }>(sql`
    select e.paperless_id from import_eintraege e where e.import_id = ${importId}
    union
    select e.paperless_id from import_eintraege e
      join importe vorher on vorher.id = e.import_id
      join importe dieser on dieser.id = ${importId}
     where dieser.quelle_id is not null and vorher.quelle_id = dieser.quelle_id and vorher.id <> dieser.id
       and e.ergebnis in ('uebernommen', 'doppelt')`);
  return new Set([...rows].map((z) => Number(z.paperless_id)));
}

/** Vorschlag aus Paperless-ngx für die Einordnung eines Dokuments, aus dem neuesten Import, der es betrifft */
export async function loadImportSuggestion(db: Database, documentId: string) {
  const [e] = await db
    .select({
      titel: importEntriesTable.titel,
      korrespondent: importEntriesTable.korrespondent,
      entstanden: importEntriesTable.entstanden,
    })
    .from(importEntriesTable)
    // Nach der bestätigten Löschung kein Vorschlag mehr: Titel und Korrespondent bleiben nur im versiegelten Ergebnis
    .where(
      and(
        eq(importEntriesTable.dokumentId, documentId),
        sql`not exists (select 1 from loeschungen l where l.dokument_id = ${documentId} and l.bestaetigt_am is not null)`,
      ),
    )
    .orderBy(sql`${importEntriesTable.erstelltAm} desc`)
    .limit(1);
  return e && (e.titel || e.korrespondent || e.entstanden) ? { ...e, herkunft: "Paperless-ngx" as const } : null;
}
