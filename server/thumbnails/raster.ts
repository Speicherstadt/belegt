import { fileURLToPath } from "node:url";
import type { PageImage, PdfReader } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { ausfuehren as runProcess } from "../inhalt/ocr.ts";
import { backgroundReader, localizePdfError, sourceFromBytes } from "../pdf/reader.ts";

/*
 * Seiten als kleine Bilder: Der Leser für PDFs (server/pdf/reader.ts) rastert eine Seite als PNG oder JPEG. Bilder
 * (JPEG, PNG) bettet pdf-lib vorher in ein PDF mit einer Seite in Bildgröße; so braucht Belegt keine weitere
 * Bibliothek zum Verkleinern. WebP, TIFF und HEIC kann pdf-lib nicht einbetten, sie bekommen kein Bild.
 */

/** Bilder, die sich verkleinern lassen */
export const IMAGE_TYPES = ["image/jpeg", "image/png"];

/** Was ein gespeichertes Vorschaubild ist: ein PNG beginnt mit seiner Signatur, alles andere ist ein JPEG */
export const thumbnailMimeType = (image: Uint8Array): "image/png" | "image/jpeg" =>
  image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47 ? "image/png" : "image/jpeg";

/** Ein PDF mit einer Seite in der Größe des Bildes (1 px = 1 pt) */
export async function imageToPdf(bytes: Uint8Array, mimeType: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const image = mimeType === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  pdf.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  return pdf.save();
}

/**
 * Erste Seite eines PDFs als Bild, width Pixel breit. Höher als viermal die Breite wird das Bild nicht: Eine schmale,
 * lange Seite (5 × 14400 pt) wird dafür schmaler gerastert, sonst wäre ihr Bild zehntausende Pixel hoch.
 */
export async function renderFirstPage(
  pdf: Uint8Array,
  { width = 300, reader = backgroundReader }: { width?: number; reader?: PdfReader } = {},
): Promise<PageImage> {
  const source = sourceFromBytes(pdf);
  const [size] = (await reader.info(source)).sizes;
  const limitedWidth = size ? Math.floor((width * 4 * size.width) / size.height) : width;
  return reader.pageImage(source, 1, Math.max(1, Math.min(width, limitedWidth)));
}

/** Seitenzahl eines PDFs, ohne das PDF in diesem Prozess zu öffnen */
export const pageCount = async (pdf: Uint8Array, reader: PdfReader = backgroundReader): Promise<number> =>
  (await reader.info(sourceFromBytes(pdf))).pages;

const WORKER_ENTRY = fileURLToPath(new URL("./raster-worker.ts", import.meta.url));

/**
 * Vorschaubild der ersten Seite, PNG oder JPEG (thumbnailMimeType): ein PDF direkt über den Leser, ein Bild erst in einem
 * eigenen Bun-Prozess mit Zeitlimit in ein PDF gebettet (pdf-lib entpackt ein PNG ganz, das hielte bei einem riesigen
 * Bild sonst den Worker auf).
 */
export async function renderThumbnail(bytes: Uint8Array, mimeType: string, timeoutMs = 120_000): Promise<Uint8Array> {
  if (mimeType !== "application/pdf" && !IMAGE_TYPES.includes(mimeType))
    throw new Error(`Kein Vorschaubild für ${mimeType}`);
  const pdf =
    mimeType === "application/pdf"
      ? bytes
      : new Uint8Array(Buffer.from(await runProcess("bun", [WORKER_ENTRY, mimeType], bytes, timeoutMs), "base64"));
  const image = await renderFirstPage(pdf).catch((err) => {
    throw localizePdfError(err);
  });
  return image.bytes;
}
