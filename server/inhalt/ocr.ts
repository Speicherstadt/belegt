import { spawnSync } from "node:child_process";
import type { PdfInfo, PdfReader } from "@speicherstadt/pdf";
import { childEnv, MAX_MEMORY_BYTES, spawnIsolated, watchMemory } from "../child-process.ts";
import { arbeitsLeser, DPI, fristPruefen, MAX_BILDPUNKTE, quelleAus, seiteRastern } from "../pdf/leser.ts";

/**
 * Texterkennung mit Tesseract (Kommandozeile, wie bei vielen Archiven). Die Seiten gescannter PDFs rastert vorher der
 * Leser für PDFs (server/pdf/leser.ts). Tesseract läuft als eigener Prozess mit Zeitlimit, damit eine schwere Datei den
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
  (verfuegbar ??= spawnSync("tesseract", ["--version"], { stdio: "ignore", env: childEnv() }).status === 0);

/** Warum ein Programm scheiterte: ein fester Text ohne Inhalt der Datei, den lesen-kind.ts deshalb weitergeben darf */
const programmFehler = (programm: string, grund: string) =>
  Object.assign(new Error(`${programm}: ${grund}`), { childProcess: true });
export const istProgrammFehler = (err: unknown): err is Error => err instanceof Error && "childProcess" in err;

/**
 * Startet ein Programm mit Eingabe auf stdin und gibt stdout zurück, ohne die Umgebung der App (server/child-process.ts).
 * Nach dem Zeitlimit oder über der Speichergrenze wird es beendet. Mit gruppe läuft es in einer eigenen Prozessgruppe,
 * und beide Grenzen beenden auch die Programme, die es selbst startet (etwa Tesseract im Kind von archivfassungImKind);
 * sonst rechneten die ohne Grenze weiter. Was es auf stderr schreibt, steht in keiner Meldung: Es kann die Datei zitieren.
 */
export function ausfuehren(
  programm: string,
  argumente: string[],
  eingabe?: Uint8Array,
  zeitlimit = ZEITLIMIT,
  { gruppe = false, speichergrenze = MAX_MEMORY_BYTES }: { gruppe?: boolean; speichergrenze?: number } = {},
): Promise<string> {
  return new Promise((ok, fehler) => {
    const p = spawnIsolated(programm, argumente, { group: gruppe });
    const abbruch = new AbortController();
    const abbrechen = (grund: string) => {
      if (abbruch.signal.aborted) return;
      abbruch.abort(grund);
      try {
        if (gruppe && p.pid) process.kill(-p.pid, "SIGKILL");
        else p.kill("SIGKILL");
      } catch {
        p.kill("SIGKILL");
      }
    };
    const uhr = setTimeout(() => abbrechen("Zeitlimit"), zeitlimit);
    const messungBeenden = watchMemory(p.pid, speichergrenze, () => abbrechen("zu viel Speicher"));
    const aufraeumen = () => {
      clearTimeout(uhr);
      messungBeenden();
    };
    const aus: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => aus.push(d));
    p.stderr.resume();
    p.on("error", (err) => {
      aufraeumen();
      fehler(err);
    });
    p.on("close", (code, signal) => {
      aufraeumen();
      if (abbruch.signal.aborted) fehler(programmFehler(programm, `abgebrochen (${abbruch.signal.reason})`));
      else if (code === 0) ok(Buffer.concat(aus).toString("utf8"));
      else fehler(programmFehler(programm, signal ? `abgebrochen (${signal})` : `beendet mit Code ${code}`));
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
    if (!(punkte <= MAX_BILDPUNKTE)) throw new Error(`Seite ${i + 1} zu groß (${width} × ${height} pt)`);
  }
  return seiten;
}

/** Text aus einem gescannten PDF: jede Seite als Bild mit 300 dpi, dann Tesseract */
export async function pdfScanText(
  bytes: Uint8Array,
  { leser = arbeitsLeser, frist }: { leser?: PdfReader; frist?: number } = {},
): Promise<string> {
  const quelle = quelleAus(bytes);
  const info = await leser.info(quelle);
  const seiten = seitenPruefen(info);
  const texte: string[] = [];
  for (const [i, groesse] of info.sizes.slice(0, seiten).entries()) {
    fristPruefen(frist);
    const bild = await seiteRastern(leser, quelle, i + 1, groesse);
    texte.push(await bildText(bild.bytes, { dpi: DPI }));
  }
  return texte.join("\f");
}
