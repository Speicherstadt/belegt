import { fileURLToPath } from "node:url";
import type { PageImage, PdfReader } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { runProcess } from "../content/ocr.ts";
import { arbeitsLeser, eingedeutscht, quelleAus } from "../pdf/leser.ts";

/*
 * Seiten als kleine Bilder: Der Leser für PDFs (server/pdf/leser.ts) rastert eine Seite als PNG oder JPEG. Bilder
 * (JPEG, PNG) bettet pdf-lib vorher in ein PDF mit einer Seite in Bildgröße; so braucht Belegt keine weitere
 * Bibliothek zum Verkleinern. WebP, TIFF und HEIC kann pdf-lib nicht einbetten, sie bekommen kein Bild.
 */

/** Bilder, die sich verkleinern lassen */
export const BILDER = ["image/jpeg", "image/png"];

/** Was ein gespeichertes Vorschaubild ist: ein PNG beginnt mit seiner Signatur, alles andere ist ein JPEG */
export const bildTyp = (bild: Uint8Array): "image/png" | "image/jpeg" =>
  bild[0] === 0x89 && bild[1] === 0x50 && bild[2] === 0x4e && bild[3] === 0x47 ? "image/png" : "image/jpeg";

/** Ein PDF mit einer Seite in der Größe des Bildes (1 px = 1 pt) */
export async function bildAlsPdf(bytes: Uint8Array, mimeType: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const bild = mimeType === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  pdf.addPage([bild.width, bild.height]).drawImage(bild, { x: 0, y: 0, width: bild.width, height: bild.height });
  return pdf.save();
}

/**
 * Erste Seite eines PDFs als Bild, breite Pixel breit. Höher als viermal die Breite wird das Bild nicht: Eine schmale,
 * lange Seite (5 × 14400 pt) wird dafür schmaler gerastert, sonst wäre ihr Bild zehntausende Pixel hoch.
 */
export async function ersteSeiteAlsBild(
  pdf: Uint8Array,
  { breite = 300, leser = arbeitsLeser }: { breite?: number; leser?: PdfReader } = {},
): Promise<PageImage> {
  const quelle = quelleAus(pdf);
  const [groesse] = (await leser.info(quelle)).sizes;
  const schmaler = groesse ? Math.floor((breite * 4 * groesse.width) / groesse.height) : breite;
  return leser.pageImage(quelle, 1, Math.max(1, Math.min(breite, schmaler)));
}

/** Seitenzahl eines PDFs, ohne das PDF in diesem Prozess zu öffnen */
export const seitenzahl = async (pdf: Uint8Array, leser: PdfReader = arbeitsLeser): Promise<number> =>
  (await leser.info(quelleAus(pdf))).pages;

const KIND = fileURLToPath(new URL("./raster-kind.ts", import.meta.url));

/**
 * Vorschaubild der ersten Seite, PNG oder JPEG (bildTyp): ein PDF direkt über den Leser, ein Bild erst in einem
 * eigenen Bun-Prozess mit Zeitlimit in ein PDF gebettet (pdf-lib entpackt ein PNG ganz, das hielte bei einem riesigen
 * Bild sonst den Worker auf).
 */
export async function vorschaubild(bytes: Uint8Array, mimeType: string, zeitlimit = 120_000): Promise<Uint8Array> {
  if (mimeType !== "application/pdf" && !BILDER.includes(mimeType))
    throw new Error(`Kein Vorschaubild für ${mimeType}`);
  const pdf =
    mimeType === "application/pdf"
      ? bytes
      : new Uint8Array(Buffer.from(await runProcess("bun", [KIND, mimeType], bytes, zeitlimit), "base64"));
  const bild = await ersteSeiteAlsBild(pdf).catch((err) => {
    throw eingedeutscht(err);
  });
  return bild.bytes;
}
