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
 * Arbeitsprozess mit Zeit- und Speichergrenze, der von der Umgebung der App nur PATH sieht (docs/betrieb.md). Zwei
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
export const createReader = (options: PdfReaderOptions = {}): PdfReader =>
  createPdfReader({ workerCommand: WORKER_COMMAND, ...options });

/**
 * Für den Hintergrund: Seiten mit 300 dpi bis MAX_PIXELS, deshalb mehr Zeit und Speicher je Auftrag als in der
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
 * Fehler, die nicht am Dokument liegen und beim nächsten Versuch weg sein können (zu viele Aufträge, Herunterfahren):
 * Sie werden nicht am Dokument festgehalten
 */
export const isTransientPdfError = (err: unknown): boolean => {
  const code = isPdfError(err) ? err.code : (err as { pdfCode?: PdfErrorCode } | null)?.pdfCode;
  return code === "busy" || code === "closed";
};

/** Wirft, wenn die Frist (Zeitpunkt in ms) vorbei ist: Viele kurze Aufträge zusammen haben sonst keine Grenze */
export function checkDeadline(deadline?: number) {
  if (deadline !== undefined && Date.now() > deadline) throw new Error("PDF: abgebrochen (Zeitlimit)");
}

/** Breite in Pixeln, mit der eine Seite dieser Größe (in Punkt, 1/72 Zoll) die Auflösung dpi hat */
export const widthForDpi = (size: PageSize, dpi: number) => Math.max(1, Math.round((size.width * dpi) / 72));

/** Breite in Pixeln, bei der die längere Seite laengste Pixel hat */
export const widthForLongestEdge = (size: PageSize, longestEdge: number) =>
  Math.max(1, Math.round((longestEdge * size.width) / Math.max(size.width, size.height)));

const lineText = (words: { text: string }[]) => words.map((w) => w.text).join(" ");

/** Der Text einer Seite, Zeile für Zeile */
export const pageText = (page: PageText): string => page.lines.map((l) => lineText(l.words)).join("\n");

/**
 * Der Text eines PDFs, Seite für Seite (getrennt durch Seitenvorschub, wie bei der Texterkennung), bis maxCharacters
 * erreicht sind. Jede Seite ist ein eigener Auftrag mit der Zeitgrenze des Lesers; deadline begrenzt alle zusammen.
 */
export async function pdfText(
  bytes: Uint8Array,
  {
    reader = backgroundReader,
    maxCharacters = 1_000_000,
    deadline,
  }: { reader?: PdfReader; maxCharacters?: number; deadline?: number } = {},
): Promise<string> {
  const source = sourceFromBytes(bytes);
  const { pages } = await reader.info(source);
  const readPages = async (pageNumber: number, previous: string[], length: number): Promise<string[]> => {
    if (pageNumber > pages || length >= maxCharacters) return previous;
    checkDeadline(deadline);
    const text = pageText(await reader.pageText(source, pageNumber));
    return readPages(pageNumber + 1, [...previous, text], length + text.length + 1);
  };
  return (await readPages(1, [], 0)).join("\f");
}

/** Eine Seite (ab 1) als Bild in der Breite, die size mit dpi ergibt; PNG oder JPEG, siehe type */
export const rasterizePage = (
  reader: PdfReader,
  source: PdfSource,
  pageNumber: number,
  size: PageSize,
  dpi = DPI,
): Promise<PageImage> => reader.pageImage(source, pageNumber, widthForDpi(size, dpi));

/** Endung der Datei zu einem Seitenbild */
export const imageExtension = (image: Pick<PageImage, "type">) => (image.type === "image/png" ? "png" : "jpg");
