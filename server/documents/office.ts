import { unzipSync } from "fflate";

/**
 * Text aus Office-Dateien für die Volltextsuche: Word, Excel und PowerPoint (Office Open XML, ECMA-376) sowie
 * OpenDocument (Text, Tabelle, Präsentation). Beides sind ZIP-Archive mit XML; Belegt liest nur die Teile mit Text und
 * entpackt höchstens MAX_UNCOMPRESSED_BYTES, damit eine präparierte Datei (ZIP-Bombe) den Worker nicht füllt.
 */

const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
/** Die Zahl der Einträge steht im Verzeichnisende und lässt sich frei behaupten (ZIP64: bis 2^32 - 1) */
const MAX_ENTRIES = 10_000;

/** Bricht ab, sobald ein ZIP mehr Einträge hat, als ein Office-Dokument braucht */
function createEntryCounter() {
  let n = 0;
  return () => {
    if (++n > MAX_ENTRIES) throw new Error("Office-Datei: zu viele Einträge");
  };
}

export const OFFICE_MIME_TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
} as const;

const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/** Namen der Einträge eines ZIP, ohne zu entpacken (Verzeichnis am Ende) */
function zipEntryNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  const countEntry = createEntryCounter();
  try {
    unzipSync(bytes, {
      filter: (f) => {
        countEntry();
        names.push(f.name);
        return false;
      },
    });
  } catch {
    return [];
  }
  return names;
}

/** Der Office-Typ am Inhalt, nicht an der Endung; sonst null */
export function detectOfficeMimeType(bytes: Uint8Array): string | null {
  if (!isZip(bytes)) return null;
  // OpenDocument: der erste Eintrag heißt mimetype und enthält den Typ unkomprimiert (ODF 1.2, Teil 3, 3.3)
  const header = Buffer.from(bytes.subarray(30, 120)).toString("latin1");
  if (header.startsWith("mimetype")) {
    for (const mimeType of [OFFICE_MIME_TYPES.odt, OFFICE_MIME_TYPES.ods, OFFICE_MIME_TYPES.odp])
      if (header.includes(mimeType)) return mimeType;
  }
  const names = zipEntryNames(bytes);
  if (!names.includes("[Content_Types].xml")) return null;
  if (names.includes("word/document.xml")) return OFFICE_MIME_TYPES.docx;
  if (names.includes("xl/workbook.xml")) return OFFICE_MIME_TYPES.xlsx;
  if (names.includes("ppt/presentation.xml")) return OFFICE_MIME_TYPES.pptx;
  return null;
}

const PREDEFINED_XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (t: string) =>
  t.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, e: string) => {
    if (!e.startsWith("#")) return PREDEFINED_XML_ENTITIES[e] ?? match;
    const code = e[1] === "x" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });

/** Text aus einem XML-Teil: Absätze und Zeilen werden zu Zeilenumbrüchen, Tabulatoren bleiben, Tags fallen weg */
function xmlText(xml: string): string {
  return decodeEntities(
    xml
      .replace(/<\/(w:p|a:p|text:p|text:h|row|table:table-row)>/g, "\n")
      .replace(/<(w:tab|w:br|text:tab|text:line-break)\b[^>]*\/>/g, (t) => (t.includes("tab") ? "\t" : "\n"))
      .replace(/<\/(c|table:table-cell)>/g, "\t")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Welche Teile Text tragen, je Typ, in Lesereihenfolge */
function textEntryFilter(mimeType: string): (name: string) => boolean {
  switch (mimeType) {
    case OFFICE_MIME_TYPES.docx:
      return (n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/.test(n);
    case OFFICE_MIME_TYPES.xlsx:
      return (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n);
    case OFFICE_MIME_TYPES.pptx:
      return (n) => /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(n);
    default:
      return (n) => n === "content.xml";
  }
}

const entryNumber = (n: string) => Number(/(\d+)\.xml$/.exec(n)?.[1] ?? 0);

/** Der Text einer Office-Datei; wirft bei zu großem oder kaputtem Inhalt */
export function officeText(bytes: Uint8Array, mimeType: string): string {
  const matches = textEntryFilter(mimeType);
  let total = 0;
  const countEntry = createEntryCounter();
  const entries = unzipSync(bytes, {
    filter: (f) => {
      countEntry();
      if (!matches(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_UNCOMPRESSED_BYTES) throw new Error("Office-Datei: entpackt zu groß");
      return true;
    },
  });
  const names = Object.keys(entries).sort(
    (a, b) => a.replace(/\d+\.xml$/, "").localeCompare(b.replace(/\d+\.xml$/, "")) || entryNumber(a) - entryNumber(b),
  );
  let text = names
    .map((n) => xmlText(new TextDecoder().decode(entries[n])))
    .filter(Boolean)
    .join("\n\n");
  if (mimeType === OFFICE_MIME_TYPES.xlsx) {
    // In den Blättern stehen bei Texten nur Nummern in die Liste sharedStrings; die Zahlen dort bleiben als Werte
    text = text.replace(/^\s*$/gm, "");
  }
  return text;
}
