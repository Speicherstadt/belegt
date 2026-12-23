import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PdfReader } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { dateityp } from "../dokumente/dateityp.ts";
import { ausfuehren, ocrSprachen, seitenPruefen } from "../inhalt/ocr.ts";
import {
  backgroundReader,
  checkDeadline,
  DPI,
  imageExtension,
  MAX_PIXELS,
  rasterizePage,
  sourceFromBytes,
} from "../pdf/reader.ts";
import { bildMasse } from "./bildmasse.ts";
import { alsPdfA } from "./pdfa.ts";

/*
 * Die Archivfassung eines Scans: Tesseract schreibt je Seite das Bild und den erkannten Text unsichtbar darüber in ein
 * PDF (Ausgabe „pdf“, ohne weitere Abhängigkeit im Image), pdfa.ts macht daraus PDF/A-2b. Ein Bild geht unverändert
 * an Tesseract (ein JPEG bettet es so ein, wie es ist); ein gescanntes PDF rastert der Leser für PDFs vorher mit 300 dpi, damit
 * nur Bilder und Text in die Fassung kommen und sie sicher PDF/A bleibt (fremde Inhalte wie Schriften, Farbräume oder
 * Skripte des Originals kämen sonst mit). Vorher abgelehnt wird, was den Worker aufhalten könnte: mehr als MAX_SEITEN
 * Seiten oder mehr als MAX_BILDPUNKTE Bildpunkte auf einer Seite.
 */

/** Größer wird keine Archivfassung gespeichert */
export const MAX_ARCHIVFASSUNG = 50 * 1024 * 1024;

export interface Fassung {
  pdf: Uint8Array;
  seiten: number;
}

function bildPruefen(bytes: Uint8Array) {
  const masse = bildMasse(bytes);
  if (!masse || masse.breite < 1 || masse.hoehe < 1) throw new Error("Bildgröße nicht lesbar");
  if (masse.breite * masse.hoehe > MAX_PIXELS)
    throw new Error(`Bild zu groß (${masse.breite} × ${masse.hoehe} Bildpunkte)`);
}

/**
 * Legt ein Bild (JPEG, PNG, WebP) als einzige Seite in den Ordner, nachdem Typ und Größe geprüft sind, und nennt die
 * Datei. Ein JPEG bettet Tesseract so ein, wie es ist.
 */
export async function bildAblegen(bytes: Uint8Array, mimeType: string, ordner: string): Promise<string[]> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType))
    throw new Error(`Keine Archivfassung für ${mimeType}`);
  bildPruefen(bytes);
  await writeFile(join(ordner, "bild"), bytes);
  return ["bild"];
}

/** Der Typ, nach dem die Fassung entsteht: Ältere Dokumente stehen als unbekannte Datei da */
export const fassungsTyp = (bytes: Uint8Array, gespeichert: string) =>
  gespeichert === "application/octet-stream" ? dateityp(bytes) : gespeichert;

/**
 * Rastert die Seiten eines gescannten PDFs mit 300 dpi in den Ordner und nennt die Dateien in der Reihenfolge der
 * Seiten. Gerastert wird der sichtbare Rahmen der Seite (Beschnitt), dessen Größe vorher geprüft ist, nicht ein
 * größerer Medienrahmen. Das PDF liest dabei nur der Arbeitsprozess des Lesers.
 */
export async function pdfRastern(
  bytes: Uint8Array,
  ordner: string,
  { leser = backgroundReader, frist }: { leser?: PdfReader; frist?: number } = {},
): Promise<string[]> {
  const quelle = sourceFromBytes(bytes);
  const info = await leser.info(quelle);
  const seiten = seitenPruefen(info, { mehrAblehnen: true });
  const bilder: string[] = [];
  for (const [i, groesse] of info.sizes.slice(0, seiten).entries()) {
    checkDeadline(frist);
    const bild = await rasterizePage(leser, quelle, i + 1, groesse);
    const name = `seite-${String(i + 1).padStart(3, "0")}.${imageExtension(bild)}`;
    await writeFile(join(ordner, name), bild.bytes);
    bilder.push(name);
  }
  return bilder;
}

/**
 * Die Fassung aus Bildern im Ordner, eine Seite je Bild: Tesseract schreibt Bild und Text, pdfa.ts macht PDF/A-2b
 * daraus. Mit dpi gilt diese Auflösung statt der Angabe im Bild (die Seitenbilder des Lesers tragen keine); sie
 * bestimmt die Größe der Seite.
 */
export async function fassungAusBildern(
  ordner: string,
  bilder: string[],
  { zeitlimit = 10 * 60_000, dpi }: { zeitlimit?: number; dpi?: number } = {},
): Promise<Fassung> {
  // Eine Liste von Bildern ergibt bei Tesseract ein PDF mit einer Seite je Bild
  await writeFile(join(ordner, "liste.txt"), `${bilder.map((b) => join(ordner, b)).join("\n")}\n`);
  const aufloesung = dpi ? ["--dpi", String(dpi)] : [];
  const argumente = [join(ordner, "liste.txt"), join(ordner, "aus"), "-l", ocrSprachen(), ...aufloesung, "pdf"];
  await ausfuehren("tesseract", argumente, undefined, zeitlimit);
  const pdf = await alsPdfA(new Uint8Array(await readFile(join(ordner, "aus.pdf"))));
  const seiten = (await PDFDocument.load(pdf, { updateMetadata: false })).getPageCount();
  if (seiten !== bilder.length) throw new Error(`Seitenzahl weicht ab (${seiten} statt ${bilder.length})`);
  if (pdf.byteLength > MAX_ARCHIVFASSUNG) throw new Error("Archivfassung zu groß");
  return { pdf, seiten };
}

/**
 * Archivfassung eines Bildes (JPEG, PNG, WebP) oder gescannten PDFs, ganz in diesem Prozess. Im Worker legt
 * archivfassungImKind Bild oder Seiten selbst ab und gibt nur Tesseract und PDF/A an ein Kind (archiv-kind.ts), das nach
 * dem Zeitlimit mit Tesseract endet.
 */
export async function archivPdf(bytes: Uint8Array, gespeichert: string, zeitlimit = 10 * 60_000): Promise<Fassung> {
  const mimeType = fassungsTyp(bytes, gespeichert);
  const ordner = await mkdtemp(join(tmpdir(), "belegt-archiv-"));
  try {
    if (mimeType === "application/pdf") {
      const bilder = await pdfRastern(bytes, ordner, { frist: Date.now() + zeitlimit });
      return await fassungAusBildern(ordner, bilder, { zeitlimit, dpi: DPI });
    }
    return await fassungAusBildern(ordner, await bildAblegen(bytes, mimeType, ordner), { zeitlimit });
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}
