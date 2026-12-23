import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import type { Derivation } from "../../shared/api/documents.ts";
import { mitAkteur as withActor } from "../db/akteur.ts";
import { ableitungen as derivations } from "../db/schema.ts";
import {
  type Umgebung as DocumentEnvironment,
  type Dokument as DocumentRow,
  zeileAnlegen as insertDocument,
  laden as loadDocument,
} from "../dokumente/dokumente.ts";
import { ausfuehren as runProcess } from "../inhalt/ocr.ts";
import { fuerDokument as findDeletion } from "../loeschung/loeschung.ts";
import { type Sicht as Scope, sichtBedingung as scopeCondition } from "../zugang/sicht.ts";
import { type DerivationOperation, derivedFilename, type PageOperation } from "./operations.ts";

/*
 * Neue Dokumente aus Seiten vorhandener: Die Quelle bleibt Byte für Byte, wie sie ist. pdf-lib läuft in einem eigenen
 * Prozess mit Zeitlimit (wie beim Trennen), denn ein kaputtes PDF hielte sonst den Server auf. Die neuen Dokumente und
 * ihre Verknüpfung (ableitungen, versiegelt) entstehen in einer Transaktion.
 */

export type EditJob = PageOperation | { operation: "zusammenfuegen" };

/** Fehler, den die Schnittstelle mit Status und Meldung beantwortet */
export const derivationError = (status: 400 | 404 | 409 | 410 | 422, message: string) =>
  Object.assign(new Error(message), { status });
export const isDerivationError = (err: unknown): err is Error & { status: 400 | 404 | 409 | 410 | 422 } =>
  err instanceof Error && "status" in err;

const WORKER_ENTRY = fileURLToPath(new URL("./edit-worker.ts", import.meta.url));

/** Wendet den Auftrag in einem eigenen Bun-Prozess an; die PDFs gehen über einen eigenen Ordner hin und zurück */
export async function runPageEditWorker(pdfs: Uint8Array[], job: EditJob, timeoutMs = 2 * 60_000) {
  const directory = await mkdtemp(join(tmpdir(), "belegt-seiten-"));
  try {
    for (const [i, pdf] of pdfs.entries()) await writeFile(join(directory, `eingabe-${i + 1}.pdf`), pdf);
    const response = JSON.parse(
      await runProcess(
        "bun",
        [WORKER_ENTRY, JSON.stringify(job), directory, String(pdfs.length)],
        undefined,
        timeoutMs,
      ).catch(() => {
        throw derivationError(422, "Das PDF lässt sich nicht bearbeiten (Zeitlimit)");
      }),
    ) as { anzahl: number } | { fehler: string; ungueltig: boolean };
    if ("fehler" in response) throw derivationError(response.ungueltig ? 400 : 422, response.fehler);
    const derived: Uint8Array[] = [];
    for (let i = 1; i <= response.anzahl; i++)
      derived.push(new Uint8Array(await readFile(join(directory, `ausgabe-${i}.pdf`))));
    return derived;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Eine Quelle: vorhanden, ein PDF, nicht gelöscht, Datei passt zu ihrem Hash */
async function loadSource(
  { db, speicher: storage }: DocumentEnvironment,
  id: string,
): Promise<{ document: DocumentRow; pdf: Uint8Array }> {
  const document = await loadDocument(db, id);
  if (!document) throw derivationError(404, "Nicht gefunden");
  if (document.mimeType !== "application/pdf") throw derivationError(400, "Nur PDFs lassen sich bearbeiten");
  if ((await findDeletion(db, id))?.bestaetigtAm) throw derivationError(410, "Das Dokument ist gelöscht");
  const bytes = await storage.laden(document.sha256).catch(() => null);
  if (!bytes) throw derivationError(409, "Die Datei fehlt oder wurde verändert");
  return { document, pdf: new Uint8Array(bytes) };
}

/** Was in parameter steht: der Auftrag ohne seinen Namen, beim Teilen dazu, welcher Teil */
function derivationParameters(job: EditJob, part: number): Record<string, unknown> {
  const { operation: _, ...rest } = job;
  return job.operation === "teilen" ? { ...rest, teil: part } : rest;
}

/**
 * Leitet aus den Quellen (beim Zusammenfügen mehrere, in dieser Reihenfolge) neue Dokumente ab. Sie kommen wie jedes
 * Original in den Eingang; Tags, Dokumenttyp und Felder der Quelle übernehmen sie nicht von selbst.
 */
export async function deriveDocuments(
  environment: DocumentEnvironment,
  { sourceIds, job, actor }: { sourceIds: string[]; job: EditJob; actor: string },
): Promise<DocumentRow[]> {
  const loaded: Awaited<ReturnType<typeof loadSource>>[] = [];
  for (const id of sourceIds) loaded.push(await loadSource(environment, id));
  const derived = await runPageEditWorker(
    loaded.map((q) => q.pdf),
    job,
  );
  const first = loaded[0]!.document;
  const operation: DerivationOperation = job.operation;
  const files: { bytes: Uint8Array; sha256: string }[] = [];
  for (const bytes of derived) files.push({ bytes, sha256: await environment.speicher.speichern(bytes) });
  return withActor(environment.db, actor, async (tx) => {
    const documents: DocumentRow[] = [];
    for (const [i, file] of files.entries()) {
      const document = await insertDocument(tx, file.sha256, {
        bytes: file.bytes,
        dateiname: derivedFilename(first.dateiname, operation, i + 1),
        quelle: "abgeleitet",
      });
      await tx.insert(derivations).values(
        loaded.map((q, position) => ({
          dokumentId: document.id,
          quelleId: q.document.id,
          position: position + 1,
          operation,
          parameter: derivationParameters(job, i + 1),
          akteur: actor,
        })),
      );
      documents.push(document);
    }
    return documents;
  });
}

/**
 * Woraus ein Dokument abgeleitet ist (aus) und was daraus abgeleitet wurde (daraus); mit Sicht (Prüfer, Mitarbeiter) nur
 * die anderen Dokumente, die darin liegen
 */
export async function getDerivations(
  db: DocumentEnvironment["db"],
  id: string,
  scope?: Scope,
): Promise<{ aus: Derivation[]; daraus: Derivation[] }> {
  const rows = await db.execute<{
    richtung: "aus" | "daraus";
    dokument_id: string;
    dateiname: string | null;
    titel: string | null;
    asn: string;
    operation: DerivationOperation;
    parameter: Record<string, unknown>;
    position: number;
    akteur: string;
    erstellt_am: Date;
    geloescht: boolean;
  }>(sql`
    select x.richtung, d.id as dokument_id, d.dateiname, e.titel, n.nummer as asn, x.operation, x.parameter,
           x.position, x.akteur, x.erstellt_am,
           exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null) as geloescht
      from (select 'aus' as richtung, quelle_id as anderes, * from ableitungen where dokument_id = ${id}
            union all
            select 'daraus', dokument_id, * from ableitungen where quelle_id = ${id}) x
      join dokumente d on d.id = x.anderes
      join archivnummern n on n.dokument_id = d.id
      left join lateral (select titel from einordnungen y where y.dokument_id = d.id
                          order by y.erstellt_am desc, y.id desc limit 1) e on true
     where ${scopeCondition("d.id", scope)}
     order by x.erstellt_am, x.position, n.nummer`);
  const links = [...rows].map((z) => ({
    richtung: z.richtung,
    dokumentId: z.dokument_id,
    dateiname: z.dateiname,
    titel: z.titel,
    asn: Number(z.asn),
    operation: z.operation,
    parameter: z.parameter,
    position: z.position,
    akteur: z.akteur,
    erstelltAm: new Date(z.erstellt_am).toISOString(),
    geloescht: z.geloescht,
  }));
  const withoutDirection = ({ richtung: _, ...v }: (typeof links)[number]): Derivation => v;
  return {
    aus: links.filter((v) => v.richtung === "aus").map(withoutDirection),
    daraus: links.filter((v) => v.richtung === "daraus").map(withoutDirection),
  };
}
