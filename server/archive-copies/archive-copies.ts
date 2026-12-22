import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { archivfassungen } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { speicherbar } from "../inhalt/erechnung.ts";
import { ausfuehren, ocrVerfuegbar } from "../inhalt/ocr.ts";
import { eingedeutscht, voruebergehend } from "../pdf/leser.ts";
import {
  type ArchiveCopy,
  archiveCopyMimeType,
  MAX_ARCHIVE_COPY_BYTES,
  rasterizePdf,
  stageImage,
} from "./create-archive-copy.ts";

/*
 * Durchsuchbare Fassung (PDF/A-2b) für Scans, erzeugt im Worker: für jedes Dokument, dessen Text aus der Texterkennung
 * kommt (Bilder und PDFs ohne Textebene, server/inhalt/) und die dabei Text hatten; ein Foto ohne Text bekommt keine,
 * durchsuchbar wäre daran nichts. Abgeleitet wie die Ansicht; maßgeblich bleibt das Original,
 * das unverändert im Speicher liegt. Mit ARCHIVFASSUNG=false oder ohne Tesseract gibt es keine.
 */

const ARCHIVE_WORKER = fileURLToPath(new URL("./archive-worker.ts", import.meta.url));

const unavailableStorageError = (message: string) => Object.assign(new Error(message), { nichtErreichbar: true });

function decodeArchiveCopy(output: string): ArchiveCopy {
  const e = JSON.parse(output) as { fehler?: string; seiten?: number; pdf?: string };
  if (e.fehler || !e.pdf || !e.seiten) throw new Error(e.fehler ?? "Keine Archivfassung");
  const pdf = new Uint8Array(Buffer.from(e.pdf, "base64"));
  if (pdf.byteLength > MAX_ARCHIVE_COPY_BYTES) throw new Error("Archivfassung zu groß");
  return { pdf, seiten: e.seiten };
}

/**
 * Die Archivfassung mit Zeitlimit. Ein gescanntes PDF rastert vorher der Leser für PDFs in seinem Arbeitsprozess, ein
 * Bild wird nur geprüft; beides liegt danach in einem Ordner dieses Prozesses. Tesseract und pdf-lib laufen in einem
 * eigenen Bun-Prozess in eigener Prozessgruppe: Nach dem Zeitlimit endet er mit dem Tesseract, das er gestartet hat;
 * ein Scan, an dem Tesseract hängt, hält so nicht den Worker auf. Den Ordner räumt dieser Prozess weg, auch wenn das
 * Kind abgebrochen wurde und selbst nicht mehr aufräumen konnte.
 */
export async function createArchiveCopyInWorker(
  bytes: Uint8Array,
  storedMimeType: string,
  timeoutMs = 10 * 60_000,
): Promise<ArchiveCopy> {
  const mimeType = archiveCopyMimeType(bytes, storedMimeType);
  const deadline = Date.now() + timeoutMs;
  const directory = await mkdtemp(join(tmpdir(), "belegt-archiv-"));
  try {
    const isPdf = mimeType === "application/pdf";
    const images = isPdf
      ? await rasterizePdf(bytes, directory, { frist: deadline }).catch((err) => {
          throw eingedeutscht(err);
        })
      : await stageImage(bytes, mimeType, directory);
    const remainingMs = Math.max(1, deadline - Date.now());
    const args = [ARCHIVE_WORKER, isPdf ? "seiten" : "bild", String(remainingMs), directory, ...images];
    return decodeArchiveCopy(await ausfuehren("bun", args, undefined, remainingMs, { gruppe: true }));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Erzeugt Archivfassungen für Scans ohne, die nicht gelöscht sind. Ein Fehler der Datei wird festgehalten, damit sie
 * nicht in jedem Lauf wieder scheitert; fehlt der Speicher kurz, endet der Lauf ohne Eintrag. Ohne Tesseract: nichts.
 */
export async function createPendingArchiveCopies(
  { db, speicher }: Umgebung,
  { batchSize = 3, timeoutMs }: { batchSize?: number; timeoutMs?: number } = {},
) {
  if (!ocrVerfuegbar()) return { created: 0, failed: 0 };
  const pending = await db.execute<{ id: string; sha256: string; mime_type: string }>(sql`
    select d.id, d.sha256, d.mime_type from dokumente d
      join inhalte i on i.dokument_id = d.id and i.ocr and i.text ~ '[^[:space:]]'
     where not exists (select 1 from archivfassungen a where a.dokument_id = d.id)
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am limit ${batchSize}`);
  let created = 0;
  let failed = 0;
  for (const d of pending) {
    let copy: ArchiveCopy;
    try {
      const bytes = await speicher.laden(d.sha256).catch(() => {
        throw unavailableStorageError("Speicher nicht erreichbar");
      });
      copy = await createArchiveCopyInWorker(new Uint8Array(bytes), d.mime_type, timeoutMs);
    } catch (err) {
      if (err instanceof Error && ("nichtErreichbar" in err || voruebergehend(err)))
        return { created, failed, message: err.message };
      const message = speicherbar(
        (err instanceof Error ? err.message : "Keine Archivfassung").split("\n")[0]!.slice(0, 300),
      );
      await db.insert(archivfassungen).values({ dokumentId: d.id, fehler: message }).onConflictDoNothing();
      failed++;
      continue;
    }
    await db
      .insert(archivfassungen)
      .values({ dokumentId: d.id, pdf: Buffer.from(copy.pdf), seiten: copy.seiten })
      .onConflictDoNothing();
    created++;
  }
  return { created, failed };
}

/** Die Archivfassung eines Dokuments als PDF, null ohne (kein Scan, noch nicht erzeugt, nicht möglich) */
export async function archiveCopyForDocument(db: Umgebung["db"], documentId: string): Promise<Uint8Array | null> {
  const [a] = await db
    .select({ pdf: archivfassungen.pdf })
    .from(archivfassungen)
    .where(eq(archivfassungen.dokumentId, documentId));
  return a?.pdf ? new Uint8Array(a.pdf) : null;
}

export async function hasArchiveCopy(db: Umgebung["db"], documentId: string): Promise<boolean> {
  const [a] = await db
    .select({ da: sql<boolean>`${archivfassungen.pdf} is not null` })
    .from(archivfassungen)
    .where(eq(archivfassungen.dokumentId, documentId));
  return a?.da ?? false;
}
