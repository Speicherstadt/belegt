import { spawn, spawnSync } from "node:child_process";
import type { PdfInfo, PdfReader } from "@speicherstadt/pdf";
import { backgroundReader, checkDeadline, DPI, MAX_PIXELS, rasterizePage, sourceFromBytes } from "../pdf/reader.ts";

/**
 * Texterkennung mit Tesseract (Kommandozeile, wie bei vielen Archiven). Die Seiten gescannter PDFs rastert vorher der
 * Leser für PDFs (server/pdf/reader.ts). Tesseract läuft als eigener Prozess mit Zeitlimit, damit eine schwere Datei den
 * Worker nicht aufhält. Fehlt es, gibt es keinen Text aus Scans; alles andere läuft weiter.
 */

/** Sprachen für Tesseract, etwa „deu+eng“ */
export const ocrSprachen = () => process.env.OCR_SPRACHEN || "deu+eng";
/** Höchstens so viele Seiten eines gescannten PDFs */
export const MAX_SEITEN = 50;
const ZEITLIMIT = 120_000;

let verfuegbar: boolean | undefined;
/** Ob Tesseract installiert ist; einmal geprüft */
export const ocrVerfuegbar = () =>
  (verfuegbar ??= spawnSync("tesseract", ["--version"], { stdio: "ignore" }).status === 0);

/**
 * Startet ein Programm mit Eingabe auf stdin und gibt stdout zurück; nach dem Zeitlimit wird es beendet. Mit gruppe
 * läuft es in einer eigenen Prozessgruppe, und das Zeitlimit beendet auch die Programme, die es selbst startet (etwa
 * Tesseract im Kind von archivfassungImKind); sonst rechneten die ohne Grenze weiter.
 */
export function ausfuehren(
  programm: string,
  argumente: string[],
  eingabe?: Uint8Array,
  zeitlimit = ZEITLIMIT,
  { gruppe = false }: { gruppe?: boolean } = {},
): Promise<string> {
  return new Promise((ok, fehler) => {
    const p = spawn(programm, argumente, { stdio: ["pipe", "pipe", "pipe"], detached: gruppe });
    let abgebrochen = false;
    const uhr = setTimeout(() => {
      abgebrochen = true;
      try {
        if (gruppe && p.pid) process.kill(-p.pid, "SIGKILL");
        else p.kill("SIGKILL");
      } catch {
        p.kill("SIGKILL");
      }
    }, zeitlimit);
    const aus: Buffer[] = [];
    let fehlertext = "";
    p.stdout.on("data", (d: Buffer) => aus.push(d));
    p.stderr.on("data", (d: Buffer) => {
      fehlertext = (fehlertext + d.toString()).slice(-500);
    });
    p.on("error", (err) => {
      clearTimeout(uhr);
      fehler(err);
    });
    p.on("close", (code, signal) => {
      clearTimeout(uhr);
      if (code === 0 && !abgebrochen) ok(Buffer.concat(aus).toString("utf8"));
      else
        fehler(
          new Error(
            signal || abgebrochen
              ? `${programm}: abgebrochen (${signal ?? "SIGKILL"})`
              : `${programm}: ${fehlertext.trim() || code}`,
          ),
        );
    });
    p.stdin.on("error", () => {});
    p.stdin.end(eingabe ? Buffer.from(eingabe) : undefined);
  });
}

/**
 * Text aus einem Bild (JPEG, PNG, WebP, TIFF). Mit dpi gilt diese Auflösung statt der Angabe im Bild: Die Seitenbilder
 * des Lesers tragen keine
 */
export const bildText = (bytes: Uint8Array, { dpi, zeitlimit }: { dpi?: number; zeitlimit?: number } = {}) =>
  ausfuehren(
    "tesseract",
    ["stdin", "stdout", "-l", ocrSprachen(), ...(dpi ? ["--dpi", String(dpi)] : [])],
    bytes,
    zeitlimit,
  );

/**
 * Prüft die Seiten eines PDFs, bevor sie gerastert werden: Jede der ersten MAX_SEITEN Seiten hat mit DPI höchstens
 * MAX_BILDPUNKTE. Mit mehrAblehnen ist ein PDF mit mehr Seiten ein Fehler, sonst zählen nur die ersten. Ergebnis: die
 * Zahl der Seiten, die gerastert werden.
 */
export function seitenPruefen(info: PdfInfo, { mehrAblehnen = false }: { mehrAblehnen?: boolean } = {}): number {
  if (mehrAblehnen && info.pages > MAX_SEITEN)
    throw new Error(`Zu viele Seiten (${info.pages}, höchstens ${MAX_SEITEN})`);
  const seiten = Math.min(info.pages, MAX_SEITEN);
  for (const [i, { width, height }] of info.sizes.slice(0, seiten).entries()) {
    const punkte = ((width * DPI) / 72) * ((height * DPI) / 72);
    if (!(punkte <= MAX_PIXELS)) throw new Error(`Seite ${i + 1} zu groß (${width} × ${height} pt)`);
  }
  return seiten;
}

/** Text aus einem gescannten PDF: jede Seite als Bild mit 300 dpi, dann Tesseract */
export async function pdfScanText(
  bytes: Uint8Array,
  { leser = backgroundReader, frist }: { leser?: PdfReader; frist?: number } = {},
): Promise<string> {
  const quelle = sourceFromBytes(bytes);
  const info = await leser.info(quelle);
  const seiten = seitenPruefen(info);
  const texte: string[] = [];
  for (const [i, groesse] of info.sizes.slice(0, seiten).entries()) {
    checkDeadline(frist);
    const bild = await rasterizePage(leser, quelle, i + 1, groesse);
    texte.push(await bildText(bild.bytes, { dpi: DPI }));
  }
  return texte.join("\f");
}
