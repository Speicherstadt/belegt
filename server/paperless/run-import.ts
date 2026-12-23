import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { countLabel } from "../../shared/count.ts";
import { entschluesseln } from "../crypto.ts";
import { mitAkteur } from "../db/akteur.ts";
import { importe, paperlessQuellen } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { MAX_UPLOAD } from "../grundlagen.ts";
import { type Abfragen, paperlessApi } from "./api.ts";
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
import { istManifest, jsonLesen, manifestLesen } from "./manifest.ts";
import { zipOeffnen } from "./zip.ts";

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
  fetchRequest?: Abfragen;
}

/** Größte Manifest-Datei; darüber hilft ein Export mit --split-manifest */
const MAX_MANIFEST = 500 * 1024 * 1024;

type RunCompletion = "fertig" | "abgebrochen";

const errorMessage = (err: unknown) => (err instanceof Error ? importErrorMessage(err) : String(err)).slice(0, 1000);

async function isCancellationRequested(environment: Umgebung, id: string): Promise<boolean> {
  const [z] = await environment.db.select({ von: importe.abbrechenVon }).from(importe).where(eq(importe.id, id));
  return !!z?.von;
}

const updateRun = (environment: Umgebung, id: string, values: Partial<typeof importe.$inferInsert>) =>
  mitAkteur(environment.db, IMPORT_ACTOR, (tx) => tx.update(importe).set(values).where(eq(importe.id, id)));

async function runApiImport(
  environment: Umgebung,
  run: typeof importe.$inferSelect,
  o: ImportOptions,
): Promise<RunCompletion> {
  const [q] = await environment.db.select().from(paperlessQuellen).where(eq(paperlessQuellen.id, run.quelleId!));
  if (!q) throw new Error("Quelle fehlt");
  const api = paperlessApi({
    url: q.url,
    token: entschluesseln(o.key, q.ciphertext).toString(),
    abfragen: o.fetchRequest,
  });
  const { felder, namen: names, anzahl } = await api.bestand();
  const v = await prepareImport(environment.db, felder);
  await updateRun(environment, run.id, { gesamt: anzahl, hinweise: v.warnings });
  const completedIds = await loadCompletedDocumentIds(environment.db, run.id);
  for (let pageNumber = 1; ; pageNumber++) {
    const { dokumente, weiter } = await api.seite(pageNumber, names);
    for (const d of dokumente) {
      if (completedIds.has(d.id)) continue;
      if (await isCancellationRequested(environment, run.id)) return "abgebrochen";
      const original = await api.original(d).catch((err: Error) => {
        // Ohne Verbindung oder ohne gültiges Token scheitert jedes weitere Dokument genauso: der Lauf endet
        if (/nicht erreichbar|Token/.test(err.message)) throw err;
        return err;
      });
      if (original instanceof Error) await recordImportError(environment.db, run.id, d, original.message);
      else await importDocument(environment, run.id, v, { ...d, checksum: original.pruefsumme }, original.bytes);
    }
    if (!weiter) return "fertig";
  }
}

async function runExportImport(
  environment: Umgebung,
  run: typeof importe.$inferSelect,
  o: ImportOptions,
): Promise<RunCompletion> {
  if (!o.importDirectory) throw new Error("Kein Importordner eingerichtet (IMPORT_ORDNER)");
  const zip = await zipOeffnen(importArchivePath(o.importDirectory, run.id));
  try {
    const names = [...zip.eintraege.keys()].filter(istManifest);
    if (!names.length) throw new Error("manifest.json fehlt; ist das ein Export von Paperless-ngx?");
    const parts: unknown[] = [];
    for (const name of names) {
      try {
        parts.push(jsonLesen(new TextDecoder().decode(await zip.lesen(name, MAX_MANIFEST))));
      } catch (err) {
        throw new Error(`${name}: ${err instanceof SyntaxError ? "kein gültiges JSON" : errorMessage(err)}`);
      }
    }
    const exp = manifestLesen(parts);
    const v: PreparedImport = await prepareImport(environment.db, exp.felder);
    const warnings = [
      ...v.warnings,
      ...(exp.papierkorb
        ? [`${countLabel(exp.papierkorb, "Dokument", "Dokumente")} im Papierkorb von Paperless-ngx nicht übernommen`]
        : []),
    ];
    await updateRun(environment, run.id, { gesamt: exp.dokumente.length, hinweise: warnings });
    const completedIds = await loadCompletedDocumentIds(environment.db, run.id);
    for (const d of exp.dokumente) {
      if (completedIds.has(d.id)) continue;
      if (await isCancellationRequested(environment, run.id)) return "abgebrochen";
      if (!d.datei) {
        await recordImportError(environment.db, run.id, d, "Original fehlt im Export (exportiert mit --data-only?)");
        continue;
      }
      const bytes = await zip.lesen(d.datei, MAX_UPLOAD).catch((err: Error) => err);
      if (bytes instanceof Error) await recordImportError(environment.db, run.id, d, bytes.message);
      else await importDocument(environment, run.id, v, d, bytes);
    }
    return "fertig";
  } finally {
    await zip.schliessen();
  }
}

/**
 * Führt den nächsten offenen Lauf aus, bis er fertig, abgebrochen oder gescheitert ist; null, wenn keiner wartet. Ein
 * hochgeladener Export wird danach aus dem Importordner entfernt.
 */
export async function runNextImport(
  environment: Umgebung,
  o: ImportOptions,
): Promise<{ id: string; status: "fertig" | "abgebrochen" | "fehler"; meldung?: string } | null> {
  const [pending] = await environment.db
    .select()
    .from(importe)
    .where(inArray(importe.status, ["wartet", "laeuft"]))
    .orderBy(asc(importe.erstelltAm), asc(importe.id))
    .limit(1);
  if (!pending) return null;
  if (pending.status === "wartet") {
    const [started] = await mitAkteur(environment.db, IMPORT_ACTOR, (tx) =>
      tx
        .update(importe)
        .set({ status: "laeuft", begonnenAm: sql`now()` })
        .where(and(eq(importe.id, pending.id), eq(importe.status, "wartet")))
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
