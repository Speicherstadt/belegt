import { spawn, spawnSync } from "node:child_process";
import type { PdfInfo, PdfReader } from "@speicherstadt/pdf";
import { arbeitsLeser, DPI, fristPruefen, MAX_BILDPUNKTE, quelleAus, seiteRastern } from "../pdf/leser.ts";

/**
 * Texterkennung mit Tesseract (Kommandozeile, wie bei vielen Archiven). Die Seiten gescannter PDFs rastert vorher der
 * Leser für PDFs (server/pdf/leser.ts). Tesseract läuft als eigener Prozess mit Zeitlimit, damit eine schwere Datei den
 * Worker nicht aufhält. Fehlt es, gibt es keinen Text aus Scans; alles andere läuft weiter.
 */

/** Sprachen für Tesseract, etwa „deu+eng“ */
export const ocrLanguages = () => process.env.OCR_SPRACHEN || "deu+eng";
/** Höchstens so viele Seiten eines gescannten PDFs */
export const MAX_PAGES = 50;
const DEFAULT_TIMEOUT_MS = 120_000;

let cachedAvailability: boolean | undefined;
/** Ob Tesseract installiert ist; einmal geprüft */
export const isOcrAvailable = () =>
  (cachedAvailability ??= spawnSync("tesseract", ["--version"], { stdio: "ignore" }).status === 0);

/**
 * Startet ein Programm mit Eingabe auf stdin und gibt stdout zurück; nach dem Zeitlimit wird es beendet. Mit processGroup
 * läuft es in einer eigenen Prozessgruppe, und das Zeitlimit beendet auch die Programme, die es selbst startet (etwa
 * Tesseract im Kind von archivfassungImKind); sonst rechneten die ohne Grenze weiter.
 */
export function runProcess(
  program: string,
  args: string[],
  eingabe?: Uint8Array,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  { processGroup = false }: { processGroup?: boolean } = {},
): Promise<string> {
  return new Promise((ok, fehler) => {
    const p = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], detached: processGroup });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (processGroup && p.pid) process.kill(-p.pid, "SIGKILL");
        else p.kill("SIGKILL");
      } catch {
        p.kill("SIGKILL");
      }
    }, timeoutMs);
    const output: Buffer[] = [];
    let stderr = "";
    p.stdout.on("data", (d: Buffer) => output.push(d));
    p.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-500);
    });
    p.on("error", (err) => {
      clearTimeout(timer);
      fehler(err);
    });
    p.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) ok(Buffer.concat(output).toString("utf8"));
      else
        fehler(
          new Error(
            signal || timedOut
              ? `${program}: abgebrochen (${signal ?? "SIGKILL"})`
              : `${program}: ${stderr.trim() || code}`,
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
export const readImageText = (bytes: Uint8Array, { dpi, timeoutMs }: { dpi?: number; timeoutMs?: number } = {}) =>
  runProcess(
    "tesseract",
    ["stdin", "stdout", "-l", ocrLanguages(), ...(dpi ? ["--dpi", String(dpi)] : [])],
    bytes,
    timeoutMs,
  );

/**
 * Prüft die Seiten eines PDFs, bevor sie gerastert werden: Jede der ersten MAX_PAGES Seiten hat mit DPI höchstens
 * MAX_BILDPUNKTE. Mit rejectExtraPages ist ein PDF mit mehr Seiten ein Fehler, sonst zählen nur die ersten. Ergebnis: die
 * Zahl der Seiten, die gerastert werden.
 */
export function checkPageLimits(
  info: PdfInfo,
  { rejectExtraPages = false }: { rejectExtraPages?: boolean } = {},
): number {
  if (rejectExtraPages && info.pages > MAX_PAGES)
    throw new Error(`Zu viele Seiten (${info.pages}, höchstens ${MAX_PAGES})`);
  const pages = Math.min(info.pages, MAX_PAGES);
  for (const [i, { width, height }] of info.sizes.slice(0, pages).entries()) {
    const pixels = ((width * DPI) / 72) * ((height * DPI) / 72);
    if (!(pixels <= MAX_BILDPUNKTE)) throw new Error(`Seite ${i + 1} zu groß (${width} × ${height} pt)`);
  }
  return pages;
}

/** Text aus einem gescannten PDF: jede Seite als Bild mit 300 dpi, dann Tesseract */
export async function pdfScanText(
  bytes: Uint8Array,
  { reader = arbeitsLeser, deadline }: { reader?: PdfReader; deadline?: number } = {},
): Promise<string> {
  const source = quelleAus(bytes);
  const info = await reader.info(source);
  const pages = checkPageLimits(info);
  const texts: string[] = [];
  for (const [i, size] of info.sizes.slice(0, pages).entries()) {
    fristPruefen(deadline);
    const image = await seiteRastern(reader, source, i + 1, size);
    texts.push(await readImageText(image.bytes, { dpi: DPI }));
  }
  return texts.join("\f");
}
