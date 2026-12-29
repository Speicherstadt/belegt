import { constants, type Dirent } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import type { DocumentEnvironment } from "../documents/documents.ts";
import { ingestDocumentOnce } from "../documents/duplicates.ts";

/*
 * Überwachter Eingangsordner (etwa das Ziel eines Scanners): Der Worker schaut alle paar Sekunden hinein, nimmt jede
 * fertig geschriebene Datei mit aufnehmen auf und entfernt sie erst danach. Was sich nicht aufnehmen lässt, verschiebt
 * er nach <ordner>/fehler/; gelöscht wird dort nichts, was nicht im Archiv liegt.
 */

/** Unterordner für Dateien, die sich nicht aufnehmen ließen */
export const ERROR_DIRECTORY = "fehler";
/** Größte Datei, wie beim Upload */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const INBOX_FOLDER_ACTOR = "system:ordner";

/**
 * Akteur im Audit-Log: system:ordner, für eine Datei in einem Unterordner mit dessen Pfad (system:ordner:Steuer/2026).
 * Daran erkennen Workflows den Unterordner (server/workflows/), auch ohne EINGANG_ORDNER_TAGS.
 */
export const folderActor = (rel: string) => {
  const parts = subfolders(rel);
  return parts.length ? `${INBOX_FOLDER_ACTOR}:${parts.join("/")}` : INBOX_FOLDER_ACTOR;
};
/** So lange muss eine leere Datei unverändert liegen, bevor sie nach fehler/ kommt: Mancher Scanner legt sie erst an */
export const EMPTY_FILE_WAIT_MS = 10 * 60_000;

/** Größe und Änderungszeit beim letzten Blick, je Pfad relativ zum Ordner */
export type FolderState = Map<string, { size: number; mtimeMs: number }>;

/**
 * Pfade, die schon beim letzten Blick mit derselben Größe und Änderungszeit da waren. Was gerade erst auftaucht oder
 * noch wächst, schreibt der Scanner vielleicht noch; es kommt frühestens beim nächsten Blick dran.
 */
export function stablePaths(previous: FolderState, current: FolderState): string[] {
  return [...current]
    .filter(([path, s]) => {
      const before = previous.get(path);
      return before !== undefined && before.size === s.size && before.mtimeMs === s.mtimeMs;
    })
    .map(([path]) => path);
}

/** Versteckte und temporäre Dateien: Punkt am Anfang, Office-Sperrdateien, halbe Downloads und Kopien */
export function isIgnored(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.startsWith("~$") ||
    name.endsWith("~") ||
    /\.(tmp|temp|part|partial|crdownload|download|swp)$/i.test(name)
  );
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 300);
const NOT_UTF8 = "Der Name ist nicht in UTF-8 geschrieben; benenne die Datei um";
const displayPath = (rel: string) => rel.split(sep).join("/");

/** Ein Unterordner oder eine Datei, die sich nicht lesen ließ (etwa fehlende Rechte); der Rest des Blicks läuft weiter */
export interface SkippedFolder {
  path: string;
  message: string;
}

/**
 * Alle Dateien unter dem Ordner, rekursiv, ohne fehler/, versteckte Ordner und Symlinks (die könnten hinausführen).
 * Lässt sich ein Unterordner oder eine Datei nicht lesen, steht sie in skippedFolders; scheitert der Eingangsordner selbst, wirft es.
 */
export async function listFolder(
  root: string,
  readDirectory: typeof readdir = readdir,
): Promise<{ state: FolderState; skippedFolders: SkippedFolder[] }> {
  const state: FolderState = new Map();
  const skippedFolders: SkippedFolder[] = [];
  async function read(directory: string) {
    let entries: Dirent[];
    try {
      entries = await readDirectory(directory, { withFileTypes: true });
    } catch (err) {
      if (directory === root) throw err;
      skippedFolders.push({ path: displayPath(relative(root, directory)), message: errorMessage(err) });
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || isIgnored(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (directory === root && entry.name === ERROR_DIRECTORY) continue;
        await read(path);
      } else if (entry.isFile()) {
        const s = await stat(path).catch((err) => {
          const rel = displayPath(relative(root, path));
          // Node und Bun setzen U+FFFD für Bytes, die kein UTF-8 sind; unter diesem Namen gibt es die Datei nicht
          if (entry.name.includes("\uFFFD")) skippedFolders.push({ path: rel, message: NOT_UTF8 });
          else if (err?.code !== "ENOENT") skippedFolders.push({ path: rel, message: errorMessage(err) });
          return null;
        });
        if (s) state.set(relative(root, path), { size: s.size, mtimeMs: s.mtimeMs });
      }
    }
  }
  await read(root);
  return { state, skippedFolders };
}

/**
 * Wirft, wenn der Ordner einer Datei nicht mehr im Eingangsordner liegt: Ein Unterordner kann zwischen Blick und Lesen
 * (oder Entfernen) durch einen Symlink nach außen ersetzt worden sein, und O_NOFOLLOW schützt nur den Dateinamen selbst
 */
async function checkParentDirectory(root: string, rel: string): Promise<void> {
  const expected = join(await realpath(root), dirname(rel));
  if ((await realpath(dirname(join(root, rel)))) !== expected) throw new Error("Ordner liegt nicht mehr im Eingang");
}

/** Liest eine Datei, ohne einem Symlink zu folgen, der zwischen Blick und Lesen an ihre Stelle getreten ist */
async function readWithoutSymlink(root: string, rel: string): Promise<Uint8Array> {
  const file = await open(join(root, rel), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await checkParentDirectory(root, rel);
    return new Uint8Array(await file.readFile());
  } finally {
    await file.close();
  }
}

/**
 * Wirft, wenn die Datei seit dem stabilen Blick gewachsen oder geändert ist: Der Scanner schreibt nach einer Pause
 * weiter. Dann bleibt sie liegen und kommt, sobald sie wieder stabil ist, vollständig ins Archiv
 */
async function checkUnchanged(path: string, previous: { size: number; mtimeMs: number }): Promise<void> {
  const s = await lstat(path);
  if (s.size !== previous.size || s.mtimeMs !== previous.mtimeMs)
    throw new Error("Datei hat sich während der Aufnahme geändert");
}

/** Verschiebt nach fehler/ mit demselben Unterpfad; gibt es den Namen dort schon, mit Zähler */
async function moveToErrorDirectory(root: string, rel: string): Promise<void> {
  await checkParentDirectory(root, rel);
  const destination = join(root, ERROR_DIRECTORY, rel);
  await mkdir(dirname(destination), { recursive: true });
  const extension = extname(destination);
  const stem = destination.slice(0, destination.length - extension.length);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? destination : `${stem} (${n})${extension}`;
    if (!(await stat(candidate).catch(() => null))) {
      await rename(join(root, rel), candidate);
      return;
    }
  }
}

/** Ein Teil, das als eigenes Dokument aufgenommen wird */
export interface ScanPart {
  bytes: Uint8Array;
  dateiname: string;
}

/**
 * Teilt eine Datei vor der Aufnahme (Stapel mit Trennblättern); null nimmt sie unverändert auf. Kommt von außen, damit
 * der Ordner ohne Barcodes testbar bleibt.
 */
export type SplitFile = (bytes: Uint8Array, filename: string) => Promise<ScanPart[] | null>;

export interface IngestResult {
  imported: number;
  duplicates: number;
  /** Je Datei, die schon im Archiv lag, die Archivnummer des vorhandenen Dokuments (fürs Log) */
  duplicateFiles: { path: string; asn: number }[];
  /** Nach fehler/ verschoben */
  failed: { path: string; message: string }[];
  /** Liegt noch im Ordner, der nächste Blick versucht es wieder (Datenbank oder Speicher nicht erreichbar) */
  retry: { path: string; message: string }[];
  /** Unterordner und Dateien, die sich nicht lesen ließen */
  skippedFolders: SkippedFolder[];
}

/** Liest eine Datei, die sich aufnehmen lässt; sonst ein Fehler, der sie nach fehler/ bringt */
async function validateAndRead(root: string, rel: string, size: number): Promise<Uint8Array> {
  if (size === 0) throw new Error("Datei ist leer");
  if (size > MAX_FILE_BYTES) throw new Error("Datei zu groß (höchstens 100 MB)");
  return readWithoutSymlink(root, rel);
}

/** Die Unterordner einer Datei relativ zum Eingangsordner, je Ebene ein Name: „Steuer/2026/a.pdf“ → Steuer, 2026 */
export function subfolders(rel: string): string[] {
  return dirname(rel)
    .split(sep)
    .map((n) => n.trim())
    .filter((n) => n && n !== ".");
}

/**
 * Nimmt die Teile auf, die noch nicht im Archiv liegen; für die anderen merkt es das vorhandene Dokument. Fehlt dessen
 * Original im Speicher, kommt es aus der Datei neu hinein; ein beschädigtes ersetzt nur das Dateisystem. Der Bucket sieht
 * nur nach, ob es eins gibt (s3.ts). Deshalb am Ende jedes Original lesen und prüfen: Die Datei ist vielleicht die letzte
 * Kopie. Gibt zurück, warum sie bleiben muss, sonst null
 */
async function ingestParts(
  environment: DocumentEnvironment,
  parts: ScanPart[],
  result: IngestResult,
  { tags, actor, rel }: { tags: string[]; actor: string; rel: string },
): Promise<string | null> {
  const defective: string[] = [];
  for (const part of parts) {
    const r = await ingestDocumentOnce(environment, {
      bytes: part.bytes,
      fileName: part.dateiname,
      source: "ordner",
      actor: actor,
      tags,
    });
    const sha256 = await environment.speicher.speichern(part.bytes);
    const status = await environment.speicher.pruefen(sha256);
    if (status !== "ok") defective.push(`${sha256.slice(0, 12)}… ${status}`);
    if (r.document) {
      result.imported++;
      continue;
    }
    result.duplicates++;
    // Ohne Sicht hat das vorhandene Dokument immer eine Archivnummer
    const file = parts.length > 1 ? `${displayPath(rel)} (${part.dateiname})` : displayPath(rel);
    result.duplicateFiles.push({ path: file, asn: r.existing.asn ?? 0 });
  }
  return defective.length
    ? `Original im Speicher nicht in Ordnung (${defective.join(", ")}); die Datei bleibt als Kopie`
    : null;
}

/**
 * Ein Blick in den Ordner: nimmt auf, was seit dem letzten Blick unverändert ist, und gibt den neuen Zustand für den
 * nächsten Blick zurück. Eine Datei, die schon im Archiv liegt, wird nur entfernt; ergebnis.duplicateFiles nennt das vorhandene
 * Dokument. Scheitert die Aufnahme selbst
 * (Datenbank, Speicher), bleibt die Datei liegen; nichts geht verloren, weil sie erst danach entfernt wird. Mit
 * tagSubfolders (EINGANG_ORDNER_TAGS) bekommt ein neues Dokument die Namen seiner Unterordner als Tags.
 */
export async function readInboxFolder(
  environment: DocumentEnvironment,
  {
    directory,
    state,
    split,
    tagSubfolders = false,
    readDirectory,
    now = Date.now(),
  }: {
    directory: string;
    state: FolderState;
    split?: SplitFile;
    tagSubfolders?: boolean;
    /** readdir; Tests stellen damit einen unlesbaren Unterordner nach */
    readDirectory?: typeof readdir;
    now?: number;
  },
): Promise<{ state: FolderState; result: IngestResult }> {
  const { state: current, skippedFolders } = await listFolder(directory, readDirectory);
  const result: IngestResult = {
    imported: 0,
    duplicates: 0,
    duplicateFiles: [],
    failed: [],
    retry: [],
    skippedFolders,
  };
  for (const rel of stablePaths(state, current)) {
    const path = join(directory, rel);
    const name = basename(rel);
    const previous = state.get(rel)!;
    // Leer und noch jung: bleibt im Zustand und wartet, bis der Scanner schreibt oder die Wartezeit um ist
    if (previous.size === 0 && now - previous.mtimeMs < EMPTY_FILE_WAIT_MS) continue;
    current.delete(rel);
    let bytes: Uint8Array;
    try {
      bytes = await validateAndRead(directory, rel, state.get(rel)!.size);
    } catch (err) {
      result.failed.push({ path: displayPath(rel), message: errorMessage(err) });
      await moveToErrorDirectory(directory, rel).catch(() => {});
      continue;
    }
    try {
      const reason = await ingestParts(
        environment,
        (await split?.(bytes, name)) ?? [{ bytes, dateiname: name }],
        result,
        {
          tags: tagSubfolders ? subfolders(rel) : [],
          actor: folderActor(rel),
          rel,
        },
      );
      if (reason) {
        // Nach fehler/, sonst läse jeder Blick das Original wieder ganz aus dem Speicher
        result.failed.push({ path: displayPath(rel), message: reason });
        await moveToErrorDirectory(directory, rel).catch(() => {});
        continue;
      }
    } catch (err) {
      result.retry.push({ path: displayPath(rel), message: errorMessage(err) });
      continue;
    }
    // Erst jetzt liegt alles im Archiv. Lässt sich die Datei nicht entfernen, nimmt der nächste Blick sie als doppelt
    await checkParentDirectory(directory, rel)
      .then(() => checkUnchanged(path, state.get(rel)!))
      .then(() => unlink(path))
      .catch((err) => result.retry.push({ path: displayPath(rel), message: errorMessage(err) }));
  }
  return { state: current, result };
}
