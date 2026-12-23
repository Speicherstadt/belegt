import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PdfReader } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { dateityp as detectMimeType } from "../dokumente/dateityp.ts";
import { ausfuehren as runProcess } from "../inhalt/ocr.ts";
import type { Teil as ScanPart } from "../ordner/ordner.ts";
import {
  arbeitsLeser as backgroundReader,
  fristPruefen as checkDeadline,
  bildEndung as imageExtension,
  eingedeutscht as localizePdfError,
  quelleAus as sourceFromBytes,
  breiteFuerLaengste as widthForLongestEdge,
} from "../pdf/leser.ts";
import { readBarcodeTexts } from "./barcode.ts";

/*
 * Gescannte Stapel an Trennblättern teilen: jede Seite über den Leser für PDFs (server/pdf/leser.ts) als Bild,
 * Barcodes darin mit zxing-wasm, dann die Seiten zwischen zwei Trennblättern mit pdf-lib als eigenes PDF. Der Stapel
 * ist nur das Transportmittel; jedes Teil wird als eigenes Original aufgenommen, die Trennblätter fallen weg.
 */

/**
 * Größe der Seitenbilder zum Suchen der Codes: die längste Seite höchstens 1800 Pixel, etwa A4 mit 150 dpi. Ein
 * gedrucktes Trennblatt liest sich damit sicher, und eine riesige Seite (wenige KB im PDF) kostet nicht Minuten.
 */
const MAX_EDGE_PIXELS = 1800;
/** Ein Stapel mit mehr Seiten wird nicht geteilt, sondern unverändert aufgenommen */
export const MAX_STACK_PAGES = 200;

/**
 * Seiten (ab 0) zwischen den Trennblättern, ohne die Trennblätter und ohne leere Teile. Ohne Trennblatt oder wenn
 * nur Trennblätter da sind: null, das PDF bleibt, wie es ist.
 */
export function partitionPages(pages: number, separatorPages: Iterable<number>): number[][] | null {
  const separators = new Set(separatorPages);
  if (separators.size === 0) return null;
  const parts: number[][] = [[]];
  for (let pageIndex = 0; pageIndex < pages; pageIndex++) {
    if (separators.has(pageIndex)) parts.push([]);
    else parts.at(-1)!.push(pageIndex);
  }
  const nonEmptyParts = parts.filter((part) => part.length > 0);
  return nonEmptyParts.length ? nonEmptyParts : null;
}

/**
 * Rastert jede Seite in den Ordner und nennt die Bilder in der Reihenfolge der Seiten; null, wenn der Stapel mehr als
 * MAX_STACK_PAGES Seiten hat. Das PDF liest dabei nur der Arbeitsprozess des Lesers.
 */
export async function rasterizeStackPages(
  pdf: Uint8Array,
  directory: string,
  { reader = backgroundReader, deadline }: { reader?: PdfReader; deadline?: number } = {},
): Promise<string[] | null> {
  const source = sourceFromBytes(pdf);
  const info = await reader.info(source);
  if (info.pages > MAX_STACK_PAGES) return null;
  const images: string[] = [];
  for (const [i, size] of info.sizes.entries()) {
    checkDeadline(deadline);
    const image = await reader.pageImage(source, i + 1, widthForLongestEdge(size, MAX_EDGE_PIXELS));
    const name = `seite-${String(i + 1).padStart(3, "0")}.${imageExtension(image)}`;
    await writeFile(join(directory, name), image.bytes);
    images.push(name);
  }
  return images;
}

/** Seiten (ab 0), auf deren Bild ein Code mit genau diesem Text steht */
export async function findSeparatorPages(directory: string, images: string[], code: string): Promise<number[]> {
  const separatorPages: number[] = [];
  for (const [i, name] of images.entries()) {
    const codes = await readBarcodeTexts(await readFile(join(directory, name)));
    if (codes.some((c) => c.trim() === code)) separatorPages.push(i);
  }
  return separatorPages;
}

/** Ein neues PDF je Teil; ohne neue Metadaten, damit dasselbe Teil immer dieselben Bytes (und denselben Hash) hat */
export async function splitPdf(pdf: Uint8Array, parts: number[][]): Promise<Uint8Array[]> {
  const source = await PDFDocument.load(pdf, { updateMetadata: false });
  const result: Uint8Array[] = [];
  for (const pages of parts) {
    const output = await PDFDocument.create({ updateMetadata: false });
    for (const page of await output.copyPages(source, pages)) output.addPage(page);
    result.push(await output.save());
  }
  return result;
}

const WORKER_ENTRY = fileURLToPath(new URL("./split-worker.ts", import.meta.url));

/**
 * Teilt einen Stapel mit Zeitlimit, ohne dass dieser Prozess das PDF selbst auseinandernimmt; null, wenn er kein
 * Trennblatt oder mehr als MAX_STACK_PAGES Seiten hat. Die Seiten rastert der Leser
 * für PDFs in seinem Arbeitsprozess; die Codes liest und die Teile schreibt (pdf-lib) ein eigener Bun-Prozess, der nach
 * dem Zeitlimit beendet wird. Seitenbilder und Teile liegen in einem eigenen Ordner, der danach weggeräumt wird.
 */
export async function splitStackInWorker(
  pdf: Uint8Array,
  code: string,
  timeoutMs = 10 * 60_000,
): Promise<Uint8Array[] | null> {
  const deadline = Date.now() + timeoutMs;
  const directory = await mkdtemp(join(tmpdir(), "belegt-teile-"));
  try {
    const images = await rasterizeStackPages(pdf, directory, { deadline }).catch((err) => {
      throw localizePdfError(err);
    });
    if (!images) return null;
    const remainingMs = Math.max(1, deadline - Date.now());
    const stdout = await runProcess("bun", [WORKER_ENTRY, code, directory, ...images], pdf, remainingMs, {
      gruppe: true,
    });
    const { teile: parts } = JSON.parse(stdout) as { teile: number };
    if (!parts) return null;
    const result: Uint8Array[] = [];
    for (let i = 1; i <= parts; i++) result.push(new Uint8Array(await readFile(join(directory, `teil-${i}.pdf`))));
    return result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** „scan.pdf“ wird „scan-1.pdf“, „scan-2.pdf“ … */
export function partFilename(filename: string, number: number): string {
  const stem = filename.replace(/\.pdf$/i, "") || "scan";
  return `${stem}-${number}.pdf`;
}

/**
 * Teilt eine Datei, wenn sie ein PDF mit Trennblättern ist; sonst null (unverändert aufnehmen). Wirft, wenn das Teilen
 * scheitert; der Aufrufer nimmt die Datei dann unverändert auf.
 */
export async function splitScanFile(
  bytes: Uint8Array,
  filename: string,
  { code, timeoutMs }: { code: string; timeoutMs?: number },
): Promise<ScanPart[] | null> {
  if (detectMimeType(bytes) !== "application/pdf") return null;
  const parts = await splitStackInWorker(bytes, code, timeoutMs);
  return parts?.map((t, i) => ({ bytes: t, dateiname: partFilename(filename, i + 1) })) ?? null;
}

/**
 * Begrenzt, wie viele Arbeiten zugleich laufen: höchstens max, bis zu maxWaiting weitere warten der Reihe nach, darüber
 * hinaus gibt es sofort null (der Aufrufer lehnt dann ab). Für das Teilen beim Upload im Server-Prozess.
 */
export function createConcurrencyLimiter(max: number, maxWaiting: number) {
  let running = 0;
  const queue: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T | null> => {
    if (running >= max) {
      if (queue.length >= maxWaiting) return null;
      await new Promise<void>((resume) => queue.push(resume));
    } else running++;
    try {
      return await work();
    } finally {
      // Der Platz geht direkt an die nächste wartende Arbeit über
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  };
}
