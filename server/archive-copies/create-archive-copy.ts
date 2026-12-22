import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PdfReader } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { dateityp } from "../dokumente/dateityp.ts";
import { ausfuehren, ocrSprachen, seitenPruefen } from "../inhalt/ocr.ts";
import { arbeitsLeser, bildEndung, DPI, fristPruefen, MAX_BILDPUNKTE, quelleAus, seiteRastern } from "../pdf/leser.ts";
import { imageDimensions } from "./image-dimensions.ts";
import { convertToPdfA } from "./pdfa.ts";

/*
 * Die Archivfassung eines Scans: Tesseract schreibt je Seite das Bild und den erkannten Text unsichtbar darüber in ein
 * PDF (Ausgabe „pdf“, ohne weitere Abhängigkeit im Image), pdfa.ts macht daraus PDF/A-2b. Ein Bild geht unverändert
 * an Tesseract (ein JPEG bettet es so ein, wie es ist); ein gescanntes PDF rastert der Leser für PDFs vorher mit 300 dpi, damit
 * nur Bilder und Text in die Fassung kommen und sie sicher PDF/A bleibt (fremde Inhalte wie Schriften, Farbräume oder
 * Skripte des Originals kämen sonst mit). Vorher abgelehnt wird, was den Worker aufhalten könnte: mehr als MAX_SEITEN
 * Seiten oder mehr als MAX_BILDPUNKTE Bildpunkte auf einer Seite.
 */

/** Größer wird keine Archivfassung gespeichert */
export const MAX_ARCHIVE_COPY_BYTES = 50 * 1024 * 1024;

export interface ArchiveCopy {
  pdf: Uint8Array;
  seiten: number;
}

function validateImage(bytes: Uint8Array) {
  const dimensions = imageDimensions(bytes);
  if (!dimensions || dimensions.width < 1 || dimensions.height < 1) throw new Error("Bildgröße nicht lesbar");
  if (dimensions.width * dimensions.height > MAX_BILDPUNKTE)
    throw new Error(`Bild zu groß (${dimensions.width} × ${dimensions.height} Bildpunkte)`);
}

/**
 * Legt ein Bild (JPEG, PNG, WebP) als einzige Seite in den Ordner, nachdem Typ und Größe geprüft sind, und nennt die
 * Datei. Ein JPEG bettet Tesseract so ein, wie es ist.
 */
export async function stageImage(bytes: Uint8Array, mimeType: string, directory: string): Promise<string[]> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType))
    throw new Error(`Keine Archivfassung für ${mimeType}`);
  validateImage(bytes);
  await writeFile(join(directory, "bild"), bytes);
  return ["bild"];
}

/** Der Typ, nach dem die Fassung entsteht: Ältere Dokumente stehen als unbekannte Datei da */
export const archiveCopyMimeType = (bytes: Uint8Array, storedMimeType: string) =>
  storedMimeType === "application/octet-stream" ? dateityp(bytes) : storedMimeType;

/**
 * Rastert die Seiten eines gescannten PDFs mit 300 dpi in den Ordner und nennt die Dateien in der Reihenfolge der
 * Seiten. Gerastert wird der sichtbare Rahmen der Seite (Beschnitt), dessen Größe vorher geprüft ist, nicht ein
 * größerer Medienrahmen. Das PDF liest dabei nur der Arbeitsprozess des Lesers.
 */
export async function rasterizePdf(
  bytes: Uint8Array,
  directory: string,
  { leser = arbeitsLeser, frist }: { leser?: PdfReader; frist?: number } = {},
): Promise<string[]> {
  const source = quelleAus(bytes);
  const info = await leser.info(source);
  const pageCount = seitenPruefen(info, { mehrAblehnen: true });
  const images: string[] = [];
  for (const [i, size] of info.sizes.slice(0, pageCount).entries()) {
    fristPruefen(frist);
    const image = await seiteRastern(leser, source, i + 1, size);
    const name = `seite-${String(i + 1).padStart(3, "0")}.${bildEndung(image)}`;
    await writeFile(join(directory, name), image.bytes);
    images.push(name);
  }
  return images;
}

/**
 * Die Fassung aus Bildern im Ordner, eine Seite je Bild: Tesseract schreibt Bild und Text, pdfa.ts macht PDF/A-2b
 * daraus. Mit dpi gilt diese Auflösung statt der Angabe im Bild (die Seitenbilder des Lesers tragen keine); sie
 * bestimmt die Größe der Seite.
 */
export async function createArchiveCopyFromImages(
  directory: string,
  images: string[],
  { timeoutMs = 10 * 60_000, dpi }: { timeoutMs?: number; dpi?: number } = {},
): Promise<ArchiveCopy> {
  // Eine Liste von Bildern ergibt bei Tesseract ein PDF mit einer Seite je Bild
  await writeFile(join(directory, "liste.txt"), `${images.map((b) => join(directory, b)).join("\n")}\n`);
  const aufloesung = dpi ? ["--dpi", String(dpi)] : [];
  const args = [join(directory, "liste.txt"), join(directory, "aus"), "-l", ocrSprachen(), ...aufloesung, "pdf"];
  await ausfuehren("tesseract", args, undefined, timeoutMs);
  const pdf = await convertToPdfA(new Uint8Array(await readFile(join(directory, "aus.pdf"))));
  const pageCount = (await PDFDocument.load(pdf, { updateMetadata: false })).getPageCount();
  if (pageCount !== images.length) throw new Error(`Seitenzahl weicht ab (${pageCount} statt ${images.length})`);
  if (pdf.byteLength > MAX_ARCHIVE_COPY_BYTES) throw new Error("Archivfassung zu groß");
  return { pdf, seiten: pageCount };
}

/**
 * Archivfassung eines Bildes (JPEG, PNG, WebP) oder gescannten PDFs, ganz in diesem Prozess. Im Worker legt
 * createArchiveCopyInWorker Bild oder Seiten selbst ab und gibt nur Tesseract und PDF/A an ein Kind (archive-worker.ts), das nach
 * dem Zeitlimit mit Tesseract endet.
 */
export async function createArchivePdf(
  bytes: Uint8Array,
  storedMimeType: string,
  timeoutMs = 10 * 60_000,
): Promise<ArchiveCopy> {
  const mimeType = archiveCopyMimeType(bytes, storedMimeType);
  const directory = await mkdtemp(join(tmpdir(), "belegt-archiv-"));
  try {
    if (mimeType === "application/pdf") {
      const images = await rasterizePdf(bytes, directory, { frist: Date.now() + timeoutMs });
      return await createArchiveCopyFromImages(directory, images, { timeoutMs, dpi: DPI });
    }
    return await createArchiveCopyFromImages(directory, await stageImage(bytes, mimeType, directory), { timeoutMs });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
