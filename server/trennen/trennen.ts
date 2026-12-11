import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PdfReader } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { dateityp } from "../dokumente/dateityp.ts";
import { ausfuehren } from "../inhalt/ocr.ts";
import type { Teil } from "../ordner/ordner.ts";
import { arbeitsLeser, bildEndung, breiteFuerLaengste, eingedeutscht, fristPruefen, quelleAus } from "../pdf/leser.ts";
import { codesLesen } from "./barcode.ts";

/*
 * Gescannte Stapel an Trennblättern teilen: jede Seite über den Leser für PDFs (server/pdf/leser.ts) als Bild,
 * Barcodes darin mit zxing-wasm, dann die Seiten zwischen zwei Trennblättern mit pdf-lib als eigenes PDF. Der Stapel
 * ist nur das Transportmittel; jedes Teil wird als eigenes Original aufgenommen, die Trennblätter fallen weg.
 */

/**
 * Größe der Seitenbilder zum Suchen der Codes: die längste Seite höchstens 1800 Pixel, etwa A4 mit 150 dpi. Ein
 * gedrucktes Trennblatt liest sich damit sicher, und eine riesige Seite (wenige KB im PDF) kostet nicht Minuten.
 */
const PIXEL = 1800;
/** Ein Stapel mit mehr Seiten wird nicht geteilt, sondern unverändert aufgenommen */
export const MAX_SEITEN = 200;

/**
 * Seiten (ab 0) zwischen den Trennblättern, ohne die Trennblätter und ohne leere Teile. Ohne Trennblatt oder wenn
 * nur Trennblätter da sind: null, das PDF bleibt, wie es ist.
 */
export function teilbereiche(seiten: number, trenner: Iterable<number>): number[][] | null {
  const t = new Set(trenner);
  if (t.size === 0) return null;
  const teile: number[][] = [[]];
  for (let s = 0; s < seiten; s++) {
    if (t.has(s)) teile.push([]);
    else teile.at(-1)!.push(s);
  }
  const voll = teile.filter((teil) => teil.length > 0);
  return voll.length ? voll : null;
}

/**
 * Rastert jede Seite in den Ordner und nennt die Bilder in der Reihenfolge der Seiten; null, wenn der Stapel mehr als
 * MAX_SEITEN Seiten hat. Das PDF liest dabei nur der Arbeitsprozess des Lesers.
 */
export async function seitenRastern(
  pdf: Uint8Array,
  ordner: string,
  { leser = arbeitsLeser, frist }: { leser?: PdfReader; frist?: number } = {},
): Promise<string[] | null> {
  const quelle = quelleAus(pdf);
  const info = await leser.info(quelle);
  if (info.pages > MAX_SEITEN) return null;
  const bilder: string[] = [];
  for (const [i, groesse] of info.sizes.entries()) {
    fristPruefen(frist);
    const bild = await leser.pageImage(quelle, i + 1, breiteFuerLaengste(groesse, PIXEL));
    const name = `seite-${String(i + 1).padStart(3, "0")}.${bildEndung(bild)}`;
    await writeFile(join(ordner, name), bild.bytes);
    bilder.push(name);
  }
  return bilder;
}

/** Seiten (ab 0), auf deren Bild ein Code mit genau diesem Text steht */
export async function trennerInBildern(ordner: string, bilder: string[], code: string): Promise<number[]> {
  const trenner: number[] = [];
  for (const [i, name] of bilder.entries()) {
    const codes = await codesLesen(await readFile(join(ordner, name)));
    if (codes.some((c) => c.trim() === code)) trenner.push(i);
  }
  return trenner;
}

/** Seiten (ab 0), auf denen ein Code mit genau diesem Text steht; die Seitenbilder liegen kurz in einem Ordner unter basis */
export async function trennerSuchen(
  pdf: Uint8Array,
  code: string,
  zeitlimit: number,
  basis = tmpdir(),
): Promise<number[]> {
  const ordner = await mkdtemp(join(basis, "belegt-trennen-"));
  try {
    const bilder = await seitenRastern(pdf, ordner, { frist: Date.now() + zeitlimit });
    return bilder ? await trennerInBildern(ordner, bilder, code) : [];
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

/** Ein neues PDF je Teil; ohne neue Metadaten, damit dasselbe Teil immer dieselben Bytes (und denselben Hash) hat */
export async function pdfTeilen(pdf: Uint8Array, teile: number[][]): Promise<Uint8Array[]> {
  const quelle = await PDFDocument.load(pdf, { updateMetadata: false });
  const ergebnis: Uint8Array[] = [];
  for (const seiten of teile) {
    const ziel = await PDFDocument.create({ updateMetadata: false });
    for (const seite of await ziel.copyPages(quelle, seiten)) ziel.addPage(seite);
    ergebnis.push(await ziel.save());
  }
  return ergebnis;
}

/** Teilt einen Stapel, ganz in diesem Prozess; null, wenn er kein Trennblatt oder mehr als MAX_SEITEN Seiten hat */
export async function stapelTeilen(
  pdf: Uint8Array,
  code: string,
  zeitlimit = 5 * 60_000,
  basis = tmpdir(),
): Promise<Uint8Array[] | null> {
  const ordner = await mkdtemp(join(basis, "belegt-trennen-"));
  try {
    const bilder = await seitenRastern(pdf, ordner, { frist: Date.now() + zeitlimit });
    if (!bilder) return null;
    const teile = teilbereiche(bilder.length, await trennerInBildern(ordner, bilder, code));
    return teile ? await pdfTeilen(pdf, teile) : null;
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

const KIND = fileURLToPath(new URL("./trennen-kind.ts", import.meta.url));

/**
 * stapelTeilen mit Zeitlimit, ohne dass dieser Prozess das PDF selbst auseinandernimmt: Die Seiten rastert der Leser
 * für PDFs in seinem Arbeitsprozess; die Codes liest und die Teile schreibt (pdf-lib) ein eigener Bun-Prozess, der nach
 * dem Zeitlimit beendet wird. Seitenbilder und Teile liegen in einem eigenen Ordner, der danach weggeräumt wird.
 */
export async function teilenImKind(
  pdf: Uint8Array,
  code: string,
  zeitlimit = 10 * 60_000,
): Promise<Uint8Array[] | null> {
  const frist = Date.now() + zeitlimit;
  const ordner = await mkdtemp(join(tmpdir(), "belegt-teile-"));
  try {
    const bilder = await seitenRastern(pdf, ordner, { frist }).catch((err) => {
      throw eingedeutscht(err);
    });
    if (!bilder) return null;
    const rest = Math.max(1, frist - Date.now());
    const aus = await ausfuehren("bun", [KIND, code, ordner, ...bilder], pdf, rest, { gruppe: true });
    const { teile } = JSON.parse(aus) as { teile: number };
    if (!teile) return null;
    const ergebnis: Uint8Array[] = [];
    for (let i = 1; i <= teile; i++) ergebnis.push(new Uint8Array(await readFile(join(ordner, `teil-${i}.pdf`))));
    return ergebnis;
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

/** „scan.pdf“ wird „scan-1.pdf“, „scan-2.pdf“ … */
export function teilName(dateiname: string, nummer: number): string {
  const stamm = dateiname.replace(/\.pdf$/i, "") || "scan";
  return `${stamm}-${nummer}.pdf`;
}

/**
 * Teilt eine Datei, wenn sie ein PDF mit Trennblättern ist; sonst null (unverändert aufnehmen). Wirft, wenn das Teilen
 * scheitert; der Aufrufer nimmt die Datei dann unverändert auf.
 */
export async function dateiTeilen(
  bytes: Uint8Array,
  dateiname: string,
  { code, zeitlimit }: { code: string; zeitlimit?: number },
): Promise<Teil[] | null> {
  if (dateityp(bytes) !== "application/pdf") return null;
  const teile = await teilenImKind(bytes, code, zeitlimit);
  return teile?.map((t, i) => ({ bytes: t, dateiname: teilName(dateiname, i + 1) })) ?? null;
}

/**
 * Begrenzt, wie viele Arbeiten zugleich laufen: höchstens max, bis zu warten weitere warten der Reihe nach, darüber
 * hinaus gibt es sofort null (der Aufrufer lehnt dann ab). Für das Teilen beim Upload im Server-Prozess.
 */
export function begrenzt(max: number, warten: number) {
  let laufend = 0;
  const schlange: (() => void)[] = [];
  return async <T>(arbeit: () => Promise<T>): Promise<T | null> => {
    if (laufend >= max) {
      if (schlange.length >= warten) return null;
      await new Promise<void>((weiter) => schlange.push(weiter));
    } else laufend++;
    try {
      return await arbeit();
    } finally {
      // Der Platz geht direkt an die nächste wartende Arbeit über
      const naechste = schlange.shift();
      if (naechste) naechste();
      else laufend--;
    }
  };
}
