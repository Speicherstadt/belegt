import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { countLabel } from "../../shared/count.ts";
import { decrypt } from "../crypto.ts";
import { withActor } from "../db/actor.ts";
import { importRunsTable, paperlessSourcesTable } from "../db/schema.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import { MAX_UPLOAD } from "../runtime.ts";
import { type PaperlessFetch, paperlessApi } from "./api.ts";
import {
  IMPORT_ACTOR,
  importDocument,
  importErrorMessage,
  loadCompletedDocumentIds,
  type PreparedImport,
  prepareImport,
  recordImportError,
} from "./import-document.ts";
import { importArchivePath, removeImportArchive } from "./import-runs.ts";
import { isManifestName, parseManifest, parseManifestJson } from "./manifest.ts";
import { openZip } from "./zip.ts";

/*
 * Ein Lauf im Worker: der älteste, der wartet oder (nach einem Neustart) noch läuft. Er geht Dokument für Dokument vor,
 * überspringt, was schon ein Ergebnis hat, und fragt vor jedem Dokument, ob jemand abbrechen will. Fällt Paperless-ngx
 * aus oder lehnt das Token ab, endet der Lauf mit Fehler; ein neuer Lauf derselben Quelle macht dort weiter.
 */

export interface ImportOptions {
  key: Buffer;
  /** Ordner für hochgeladene Exporte, den Server und Worker teilen */
  importDirectory?: string;
  /** HTTP zu Paperless-ngx; Tests geben eigenes */
  fetchRequest?: PaperlessFetch;
}

/** Größte Manifest-Datei; darüber hilft ein Export mit --split-manifest */
const MAX_MANIFEST = 500 * 1024 * 1024;

type RunCompletion = "fertig" | "abgebrochen";

const errorMessage = (err: unknown) => (err instanceof Error ? importErrorMessage(err) : String(err)).slice(0, 1000);

async function isCancellationRequested(environment: DocumentEnvironment, id: string): Promise<boolean> {
  const [z] = await environment.db
    .select({ von: importRunsTable.abbrechenVon })
    .from(importRunsTable)
    .where(eq(importRunsTable.id, id));
  return !!z?.von;
}

const updateRun = (
  environment: DocumentEnvironment,
  id: string,
  values: Partial<typeof importRunsTable.$inferInsert>,
) =>
  withActor(environment.db, IMPORT_ACTOR, (tx) =>
    tx.update(importRunsTable).set(values).where(eq(importRunsTable.id, id)),
  );

async function runApiImport(
  environment: DocumentEnvironment,
  run: typeof importRunsTable.$inferSelect,
  o: ImportOptions,
): Promise<RunCompletion> {
  const [q] = await environment.db
    .select()
    .from(paperlessSourcesTable)
    .where(eq(paperlessSourcesTable.id, run.quelleId!));
  if (!q) throw new Error("Quelle fehlt");
  const api = paperlessApi({
    url: q.url,
    token: decrypt(o.key, q.ciphertext).toString(),
    fetchRequest: o.fetchRequest,
  });
  const { fields: felder, names, totalCount: anzahl } = await api.catalog();
  const v = await prepareImport(environment.db, felder);
  await updateRun(environment, run.id, { gesamt: anzahl, hinweise: v.warnings });
  const completedIds = await loadCompletedDocumentIds(environment.db, run.id);
  /** Geht die Liste einmal durch; „neues“, wenn etwas dabei war, das noch nicht dran war */
  const durchgang = async (): Promise<"abgebrochen" | "neues" | "nichts"> => {
    const vorher = completedIds.size;
    for (let pageNumber = 1; ; pageNumber++) {
      const { documents: dokumente, hasNextPage: weiter } = await api.page(pageNumber, names, completedIds);
      for (const d of dokumente) {
        if (await isCancellationRequested(environment, run.id)) return "abgebrochen";
        const original = await api.original(d).catch((err: Error) => {
          // Ohne Verbindung oder ohne gültiges Token scheitert jedes weitere Dokument genauso: der Lauf endet
          if (/nicht erreichbar|Token/.test(err.message)) throw err;
          return err;
        });
        if (original instanceof Error) await recordImportError(environment.db, run.id, d, original.message);
        else await importDocument(environment, run.id, v, { ...d, checksum: original.checksum }, original.bytes);
        completedIds.add(d.id);
      }
      if (!weiter) return completedIds.size > vorher ? "neues" : "nichts";
    }
  };
  // Verschwindet währenddessen ein Dokument in Paperless-ngx, rücken die folgenden eine Stelle vor, und eines fällt
  // zwischen zwei Seiten: Fertig ist der Import erst, wenn ein Durchgang nichts Neues mehr bringt
  for (;;) {
    const ergebnis = await durchgang();
    if (ergebnis !== "neues") return ergebnis === "nichts" ? "fertig" : ergebnis;
  }
}

async function runExportImport(
  environment: DocumentEnvironment,
  run: typeof importRunsTable.$inferSelect,
  o: ImportOptions,
): Promise<RunCompletion> {
  if (!o.importDirectory) throw new Error("Kein Importordner eingerichtet (IMPORT_ORDNER)");
  const zip = await openZip(importArchivePath(o.importDirectory, run.id));
  try {
    const names = [...zip.entries.keys()].filter(isManifestName);
    if (!names.length) throw new Error("manifest.json fehlt; ist das ein Export von Paperless-ngx?");
    const parts: unknown[] = [];
    for (const name of names) {
      try {
        parts.push(parseManifestJson(new TextDecoder().decode(await zip.read(name, MAX_MANIFEST))));
      } catch (err) {
        throw new Error(`${name}: ${err instanceof SyntaxError ? "kein gültiges JSON" : errorMessage(err)}`);
      }
    }
    const exp = parseManifest(parts);
    const v: PreparedImport = await prepareImport(environment.db, exp.fields);
    const warnings = [
      ...v.warnings,
      ...(exp.trashCount
        ? [`${countLabel(exp.trashCount, "Dokument", "Dokumente")} im Papierkorb von Paperless-ngx nicht übernommen`]
        : []),
    ];
    await updateRun(environment, run.id, { gesamt: exp.documents.length, hinweise: warnings });
    const completedIds = await loadCompletedDocumentIds(environment.db, run.id);
    for (const d of exp.documents) {
      if (completedIds.has(d.id)) continue;
      if (await isCancellationRequested(environment, run.id)) return "abgebrochen";
      if (!d.fileName) {
        await recordImportError(environment.db, run.id, d, "Original fehlt im Export (exportiert mit --data-only?)");
        continue;
      }
      const bytes = await zip.read(d.fileName, MAX_UPLOAD).catch((err: Error) => err);
      if (bytes instanceof Error) await recordImportError(environment.db, run.id, d, bytes.message);
      else await importDocument(environment, run.id, v, d, bytes);
    }
    return "fertig";
  } finally {
    await zip.close();
  }
}

/**
 * Führt den nächsten offenen Lauf aus, bis er fertig, abgebrochen oder gescheitert ist; null, wenn keiner wartet. Ein
 * hochgeladener Export wird danach aus dem Importordner entfernt.
 */
export async function runNextImport(
  environment: DocumentEnvironment,
  o: ImportOptions,
): Promise<{ id: string; status: "fertig" | "abgebrochen" | "fehler"; meldung?: string } | null> {
  const [pending] = await environment.db
    .select()
    .from(importRunsTable)
    .where(inArray(importRunsTable.status, ["wartet", "laeuft"]))
    .orderBy(asc(importRunsTable.erstelltAm), asc(importRunsTable.id))
    .limit(1);
  if (!pending) return null;
  if (pending.status === "wartet") {
    const [started] = await withActor(environment.db, IMPORT_ACTOR, (tx) =>
      tx
        .update(importRunsTable)
        .set({ status: "laeuft", begonnenAm: sql`now()` })
        .where(and(eq(importRunsTable.id, pending.id), eq(importRunsTable.status, "wartet")))
        .returning(),
    );
    if (!started) return null;
  }
  try {
    const completion =
      pending.art === "api"
        ? await runApiImport(environment, pending, o)
        : await runExportImport(environment, pending, o);
    await updateRun(environment, pending.id, { status: completion, beendetAm: new Date() });
    if (pending.art === "export") await removeImportArchive(o.importDirectory, pending.id);
    return { id: pending.id, status: completion };
  } catch (err) {
    await updateRun(environment, pending.id, { status: "fehler", meldung: errorMessage(err), beendetAm: new Date() });
    if (pending.art === "export") await removeImportArchive(o.importDirectory, pending.id);
    return { id: pending.id, status: "fehler", meldung: errorMessage(err) };
  }
}
