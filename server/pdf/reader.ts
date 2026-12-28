import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  createPdfReader,
  type PageImage,
  type PageSize,
  type PageText,
  PdfError,
  type PdfErrorCode,
  type PdfReader,
  type PdfReaderOptions,
  type PdfSource,
} from "@speicherstadt/pdf";

/*
 * Fremde PDFs (Uploads, Mail-Anhänge, Scans) liest nur @speicherstadt/pdf: MuPDF als WebAssembly in einem eigenen
 * Arbeitsprozess mit Zeit- und Speichergrenze, der von der Umgebung der App nur PATH sieht (docs/absicherung.md). Zwei
 * Leser, jeder mit eigenem Prozess: einer für die Oberfläche (Seitenbilder, Text einer Seite), einer für die Arbeit im
 * Hintergrund (Volltext, Rastern für Tesseract und Barcodes, Vorschaubilder). So wartet die Vorschau nicht hinter
 * einem Stapel Scans. Ein Prozess startet erst mit dem ersten Auftrag und endet nach einer Minute ohne Arbeit.
 */

const MIB = 1024 * 1024;
const WORKER_ENTRY = fileURLToPath(new URL("../pdf-worker.ts", import.meta.url));
/** --no-install: Bun holt ein fehlendes Paket sonst beim Import aus dem Netz (README des Pakets) */
const WORKER_COMMAND = [process.versions.bun ? process.execPath : "bun", "--no-install", WORKER_ENTRY];

/** Auflösung, mit der gescannte PDFs gerastert werden (Texterkennung und Archivfassung) */
export const DPI = 300;
/** Höchstens so viele Bildpunkte je Seite; A4 mit 300 dpi sind 8,7 Millionen, A2 35 Millionen */
export const MAX_PIXELS = 50_000_000;

/** Ein Leser mit dem Arbeitsprozess von Belegt; Tests geben engere Grenzen mit */
export const createReader = (optionen: PdfReaderOptions = {}): PdfReader =>
  createPdfReader({ workerCommand: WORKER_COMMAND, ...optionen });

/**
 * Für den Hintergrund: Seiten mit 300 dpi bis MAX_BILDPUNKTE, deshalb mehr Zeit und Speicher je Auftrag als in der
 * Oberfläche, und PDFs bis zur Größe, die Belegt annimmt (100 MB).
 */
export const backgroundReader = createReader({
  timeoutMs: 120_000,
  maxMemoryBytes: 1536 * MIB,
  maxBytes: 128 * MIB,
  maxPixels: MAX_PIXELS,
});

/** Für die Oberfläche, mit den Grenzen des Pakets: 20 s und 512 MiB je Auftrag, PDFs bis 64 MiB, Bilder bis 16 Millionen Bildpunkte */
export const interactiveReader = createReader();

/** Beim Herunterfahren: beendet die Arbeitsprozesse und lehnt ab, was noch wartet */
export function closeReaders() {
  backgroundReader.close();
  interactiveReader.close();
}

/** Bytes als Quelle für einen Leser; der Schlüssel ist ihr SHA-256 */
export const sourceFromBytes = (bytes: Uint8Array): PdfSource => ({
  key: createHash("sha256").update(bytes).digest("hex"),
  load: () => bytes,
});

const MESSAGES: Record<PdfErrorCode, string> = {
  unreadable: "Das PDF lässt sich nicht lesen",
  password: "Das PDF ist mit einem Passwort geschützt",
  page: "Diese Seite gibt es nicht",
  "too-large": "Das PDF ist zu groß",
  timeout: "Das Lesen des PDFs hat zu lange gedauert",
  memory: "Das Lesen des PDFs braucht zu viel Speicher",
  crashed: "Der Arbeitsprozess für PDFs wurde unerwartet beendet",
  closed: "Der Leser für PDFs wurde geschlossen",
  aborted: "Das Lesen des PDFs wurde abgebrochen",
  busy: "Gerade warten zu viele PDFs, gleich noch einmal",
};

export const isPdfError = (err: unknown): err is PdfError => err instanceof PdfError;

/** Die Meldung zu einem Fehler des Lesers auf Deutsch; sie zitiert nie das Dokument */
export const pdfErrorMessage = (code: PdfErrorCode): string => MESSAGES[code];

/** Fehler des Lesers mit deutscher Meldung, wie sie in der Datenbank und im Log steht; alles andere bleibt */
export const localizePdfError = (err: unknown): unknown =>
  isPdfError(err) ? Object.assign(new Error(pdfErrorMessage(err.code)), { pdfCode: err.code }) : err;

/**
 * Fehler, die nicht am Dokument liegen und beim nächsten Versuch weg sein können (zu viele Aufträge, Herunterfahren,
 * voller Datenträger; ein Kindprozess gibt davon nur die Meldung weiter):
 * Sie werden nicht am Dokument festgehalten
 */
export const isTransientPdfError = (err: unknown): boolean => {
  const code = isPdfError(err) ? err.code : (err as { pdfCode?: PdfErrorCode } | null)?.pdfCode;
  return code === "busy" || code === "closed" || (err instanceof Error && err.message.startsWith("ENOSPC"));
};

/** Wirft, wenn die Frist (Zeitpunkt in ms) vorbei ist: Viele kurze Aufträge zusammen haben sonst keine Grenze */
export function checkDeadline(frist?: number) {
  if (frist !== undefined && Date.now() > frist) throw new Error("PDF: abgebrochen (Zeitlimit)");
}

/** Breite in Pixeln, mit der eine Seite dieser Größe (in Punkt, 1/72 Zoll) die Auflösung dpi hat */
export const widthForDpi = (groesse: PageSize, dpi: number) => Math.max(1, Math.round((groesse.width * dpi) / 72));

/** Breite in Pixeln, bei der die längere Seite laengste Pixel hat */
export const widthForLongestEdge = (groesse: PageSize, laengste: number) =>
  Math.max(1, Math.round((laengste * groesse.width) / Math.max(groesse.width, groesse.height)));

const lineText = (woerter: { text: string }[]) => woerter.map((w) => w.text).join(" ");

/** Der Text einer Seite, Zeile für Zeile */
export const pageText = (seite: PageText): string => seite.lines.map((l) => lineText(l.words)).join("\n");

/**
 * Der Text eines PDFs, Seite für Seite (getrennt durch Seitenvorschub, wie bei der Texterkennung), bis maxZeichen
 * erreicht sind. Jede Seite ist ein eigener Auftrag mit der Zeitgrenze des Lesers; frist begrenzt alle zusammen.
 */
export async function pdfText(
  bytes: Uint8Array,
  {
    leser = backgroundReader,
    maxZeichen = 1_000_000,
    frist,
  }: { leser?: PdfReader; maxZeichen?: number; frist?: number } = {},
): Promise<string> {
  const quelle = sourceFromBytes(bytes);
  const { pages } = await leser.info(quelle);
  const lesen = async (nr: number, bisher: string[], laenge: number): Promise<string[]> => {
    if (nr > pages || laenge >= maxZeichen) return bisher;
    checkDeadline(frist);
    const text = pageText(await leser.pageText(quelle, nr));
    return lesen(nr + 1, [...bisher, text], laenge + text.length + 1);
  };
  return (await lesen(1, [], 0)).join("\f");
}

/** Eine Seite (ab 1) als Bild in der Breite, die groesse mit dpi ergibt; PNG oder JPEG, siehe type */
export const rasterizePage = (
  leser: PdfReader,
  quelle: PdfSource,
  nr: number,
  groesse: PageSize,
  dpi = DPI,
): Promise<PageImage> => leser.pageImage(quelle, nr, widthForDpi(groesse, dpi));

/** Endung der Datei zu einem Seitenbild */
export const imageExtension = (bild: Pick<PageImage, "type">) => (bild.type === "image/png" ? "png" : "jpg");
