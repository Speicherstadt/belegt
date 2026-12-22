import { fileURLToPath } from "node:url";
import { extractEmbeddedXml } from "@speicherstadt/einvoice/read-pdf";
import type { PdfReader } from "@speicherstadt/pdf";
import { eq, sql } from "drizzle-orm";
import type { EInvoice } from "../../shared/api/documents.ts";
import { inhalte } from "../db/schema.ts";
import { dateityp } from "../dokumente/dateityp.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { OFFICE_TYPEN, officeText } from "../dokumente/office.ts";
import { eingedeutscht, pdfText, voruebergehend } from "../pdf/leser.ts";
import { parseInvoiceContent, sanitizeStoredText } from "./invoice.ts";
import { isOcrAvailable, pdfScanText, readImageText, runProcess } from "./ocr.ts";

const OFFICE: string[] = Object.values(OFFICE_TYPEN);
/** Was der Worker immer liest (ohne Texterkennung); unbekannte Dateien prüft er auf Office oder Text */
export const READABLE_MIME_TYPES = [
  "application/pdf",
  "application/xml",
  "text/plain",
  "application/octet-stream",
  ...OFFICE,
];

/** So viel Text wird höchstens gespeichert; für die Suche reicht das, das Original bleibt vollständig */
const MAX_TEXT = 1_000_000;

/** Namen eingebetteter E-Rechnungen: ZUGFeRD 1 und 2, Factur-X und XRechnung im PDF */
const EMBEDDED_INVOICE_NAME = /^(factur-x|zugferd-invoice|xrechnung)\.xml$/i;

export interface ExtractedContent {
  text: string;
  erechnung: EInvoice | null;
  /** Text aus der Texterkennung */
  ocr?: boolean;
}

/** Bilder, die Tesseract liest; HEIC nicht */
const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Ein PDF mit so wenig Text ist ein Scan */
const hasLittleText = (text: string) => text.replace(/\s/g, "").length < 20;

/** Gekürzt auf MAX_TEXT, ohne Zeichen, die Postgres nicht speichert (sanitizeStoredText) */
const limitTextForStorage = (text: string) => sanitizeStoredText(text.slice(0, MAX_TEXT));

export async function extractEmbeddedInvoiceXml(bytes: Uint8Array): Promise<string | null> {
  const embedded = await extractEmbeddedXml(bytes);
  return embedded && EMBEDDED_INVOICE_NAME.test(embedded.filename) ? embedded.xml : null;
}

/**
 * Text eines PDFs über den Leser für PDFs (server/pdf/leser.ts), bei einem Scan mit ocr über die Texterkennung. Das
 * PDF selbst öffnet dieser Prozess dabei nie.
 */
async function readPdfText(
  bytes: Uint8Array,
  erechnung: EInvoice | null,
  { ocr, deadline, reader }: { ocr: boolean; deadline?: number; reader?: PdfReader },
): Promise<ExtractedContent> {
  const text = await pdfText(bytes, { maxZeichen: MAX_TEXT, frist: deadline, leser: reader });
  if (ocr && hasLittleText(text))
    return { text: limitTextForStorage(await pdfScanText(bytes, { deadline, reader })), erechnung, ocr: true };
  return { text: limitTextForStorage(text), erechnung };
}

/** Der Typ, nach dem gelesen wird: Ältere Dokumente stehen als unbekannte Datei da, ihr Typ kommt dann aus dem Inhalt */
const contentMimeType = (bytes: Uint8Array, storedMimeType: string) =>
  storedMimeType === "application/octet-stream" ? dateityp(bytes) : storedMimeType;

/**
 * Liest Text und E-Rechnung aus einer Datei. Mit ocr gehen Bilder und PDFs ohne Text durch die Texterkennung, sonst
 * ergeben sie leeren Text.
 */
export async function readContent(
  bytes: Uint8Array,
  storedMimeType: string,
  { ocr = false } = {},
): Promise<ExtractedContent> {
  const mimeType = contentMimeType(bytes, storedMimeType);
  if (mimeType === "application/pdf") {
    const xml = await extractEmbeddedInvoiceXml(bytes);
    return readPdfText(bytes, xml ? parseInvoiceContent(xml) : null, { ocr });
  }
  if (OFFICE.includes(mimeType)) return { text: limitTextForStorage(officeText(bytes, mimeType)), erechnung: null };
  if (mimeType === "text/plain") return { text: limitTextForStorage(new TextDecoder().decode(bytes)), erechnung: null };
  if (ocr && IMAGE_MIME_TYPES.includes(mimeType))
    return { text: limitTextForStorage(await readImageText(bytes)), erechnung: null, ocr: true };
  if (mimeType === "application/xml") {
    const xml = new TextDecoder().decode(bytes);
    return { text: "", erechnung: parseInvoiceContent(xml) };
  }
  return { text: "", erechnung: null };
}

/**
 * Das XML einer E-Rechnung: die Datei selbst (XRechnung) oder das in ein PDF eingebettete (ZUGFeRD, Factur-X); null,
 * wenn es keine E-Rechnung ist. Für die Prüfung mit dem KoSIT-Validator (server/erechnung/)
 */
export async function invoiceXml(bytes: Uint8Array, storedMimeType: string): Promise<string | null> {
  const mimeType = contentMimeType(bytes, storedMimeType);
  if (mimeType === "application/xml") {
    const xml = new TextDecoder().decode(bytes);
    return parseInvoiceContent(xml) ? xml : null;
  }
  if (mimeType !== "application/pdf") return null;
  const xml = await extractEmbeddedInvoiceXml(bytes);
  return xml && parseInvoiceContent(xml) ? xml : null;
}

const READER_SCRIPT = fileURLToPath(new URL("./read-worker.ts", import.meta.url));

/**
 * lesen mit Zeitlimit, ohne dass dieser Prozess eine fremde Datei selbst auseinandernimmt: Den Text eines PDFs holt
 * der Leser für PDFs in seinem Arbeitsprozess, alles andere (die eingebettete E-Rechnung, Office, Bilder) liest ein
 * eigener Bun-Prozess, der nach dem Zeitlimit beendet wird. Ein bösartiges oder kaputtes PDF hielte sonst den ganzen
 * Worker an, mit Mailabruf und Webhooks.
 */
export async function readContentInWorker(
  bytes: Uint8Array,
  storedMimeType: string,
  { ocr = false, timeoutMs = 10 * 60_000, reader }: { ocr?: boolean; timeoutMs?: number; reader?: PdfReader } = {},
): Promise<ExtractedContent> {
  const mimeType = contentMimeType(bytes, storedMimeType);
  if (mimeType !== "application/pdf") {
    const output = await runProcess("bun", [READER_SCRIPT, mimeType, ocr ? "ocr" : ""], bytes, timeoutMs);
    return JSON.parse(output) as ExtractedContent;
  }
  const deadline = Date.now() + timeoutMs;
  const output = await runProcess("bun", [READER_SCRIPT, mimeType, "erechnung"], bytes, timeoutMs);
  const { erechnung } = JSON.parse(output) as { erechnung: EInvoice | null };
  return readPdfText(bytes, erechnung, { ocr, deadline, reader }).catch((err) => {
    throw eingedeutscht(err);
  });
}

/** invoiceXml im eigenen Prozess mit Zeitlimit, aus demselben Grund wie readContentInWorker */
export async function invoiceXmlInWorker(bytes: Uint8Array, mimeType: string, timeoutMs = 60_000) {
  const output = await runProcess("bun", [READER_SCRIPT, mimeType, "xml"], bytes, timeoutMs);
  return (JSON.parse(output) as { xml: string | null }).xml;
}

/**
 * Liest die Inhalte der Dokumente, die noch keine haben (PDF und XML, mit Texterkennung auch Bilder; nicht gelöscht).
 * Kommt die Texterkennung später dazu, liest es Scans und Bilder ohne Text noch einmal. Läuft im Worker, damit der
 * Upload schnell bleibt und jeder Weg ins Archiv erfasst ist. Ein Fehler wird festgehalten, damit dieselbe Datei
 * nicht in jedem Lauf wieder scheitert. leser ist der Leser für PDFs; Tests geben einen mit engen Grenzen.
 */
export async function extractPendingContent(
  { db, speicher }: Umgebung,
  {
    batchSize = 20,
    ocr = isOcrAvailable(),
    timeoutMs,
    reader,
  }: { batchSize?: number; ocr?: boolean; timeoutMs?: number; reader?: PdfReader } = {},
) {
  const readableTypes = sql`array[${sql.join(
    READABLE_MIME_TYPES.map((b) => sql`${b}`),
    sql`, `,
  )}]::text[]`;
  const imageTypes = sql`array[${sql.join(
    IMAGE_MIME_TYPES.map((b) => sql`${b}`),
    sql`, `,
  )}]::text[]`;
  const pending = await db.execute<{ id: string; sha256: string; mime_type: string }>(sql`
    select d.id, d.sha256, d.mime_type from dokumente d
      left join inhalte i on i.dokument_id = d.id
     where (d.mime_type = any(${readableTypes}) or (${ocr} and d.mime_type = any(${imageTypes})))
       and (i.dokument_id is null
            or (${ocr} and not i.ocr and i.fehler is null
                and (d.mime_type = 'application/pdf' or d.mime_type = any(${imageTypes}))
                and length(regexp_replace(i.text, '[[:space:]]', '', 'g')) < 20))
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am limit ${batchSize}`);
  let processed = 0;
  let failed = 0;
  for (const d of pending) {
    try {
      const bytes = await speicher.laden(d.sha256);
      const g = await readContentInWorker(new Uint8Array(bytes), d.mime_type, { ocr, timeoutMs, reader });
      const values = { text: g.text, erechnung: g.erechnung, ocr: g.ocr ?? false, fehler: null, erzeugtAm: new Date() };
      await db
        .insert(inhalte)
        .values({ dokumentId: d.id, ...values })
        .onConflictDoUpdate({ target: inhalte.dokumentId, set: values });
      processed++;
    } catch (err) {
      // Nicht die Schuld der Datei (Herunterfahren, zu viele Aufträge): beim nächsten Lauf noch einmal
      if (voruebergehend(err)) continue;
      // Die Meldung eines Datenbankfehlers enthält die Parameter, also den Text; sie gehört nicht in die Zeile
      const message = sanitizeStoredText(
        (err instanceof Error && !(err.cause || "code" in err) ? err.message : "Nicht lesbar")
          .split("\n")[0]!
          .slice(0, 500),
      );
      await db
        .insert(inhalte)
        .values({ dokumentId: d.id, fehler: message })
        .onConflictDoUpdate({ target: inhalte.dokumentId, set: { fehler: message } });
      failed++;
    }
  }
  return { processed, failed };
}

export async function contentForDocument(db: Umgebung["db"], documentId: string) {
  const [i] = await db
    .select({
      erechnung: inhalte.erechnung,
      fehler: inhalte.fehler,
      ocr: inhalte.ocr,
      textLaenge: sql<number>`length(${inhalte.text})`,
    })
    .from(inhalte)
    .where(eq(inhalte.dokumentId, documentId));
  return i ? { ...i, erechnung: i.erechnung as EInvoice | null, textLaenge: Number(i.textLaenge) } : null;
}

/** Ein Ausschnitt des gelesenen Texts, für Programme, die nicht alles auf einmal brauchen */
export async function documentText(db: Umgebung["db"], documentId: string, offset = 0, length = 20_000) {
  const [i] = await db
    .select({
      text: sql<string>`substr(${inhalte.text}, ${offset + 1}, ${length})`,
      gesamt: sql<number>`length(${inhalte.text})`,
    })
    .from(inhalte)
    .where(eq(inhalte.dokumentId, documentId));
  return i ? { text: i.text, von: offset, gesamt: Number(i.gesamt) } : null;
}
