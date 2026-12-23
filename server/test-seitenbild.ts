import type { PageImage } from "@speicherstadt/pdf";
import { backgroundReader, pdfText, sourceFromBytes } from "./pdf/reader.ts";

/*
 * Für Tests: Seiten eines selbst erzeugten PDFs als Bild (wie aus einem Scanner) und der Text eines PDFs, beides über
 * den Leser für PDFs, damit kein Test ein weiteres Programm oder eine Bildbibliothek braucht.
 */

/** Seite (ab 1) als Bild, breite Pixel breit; eine Seite mit wenig Text ergibt ein PNG, ein Foto ein JPEG */
export const seitenbild = (pdf: Uint8Array, breite: number, seite = 1): Promise<PageImage> =>
  backgroundReader.pageImage(sourceFromBytes(pdf), seite, breite);

/** Wie seitenbild, aber sicher ein PNG (für pdf-lib embedPng und Tests, die ein PNG hochladen) */
export async function seitenPng(pdf: Uint8Array, breite: number, seite = 1): Promise<Uint8Array> {
  const bild = await seitenbild(pdf, breite, seite);
  if (bild.type !== "image/png") throw new Error(`Kein PNG, sondern ${bild.type}`);
  return bild.bytes;
}

/** Der Text eines PDFs, auch der unsichtbare einer Archivfassung */
export const textAus = (pdf: Uint8Array): Promise<string> => pdfText(pdf);
