import { sniff } from "@speicherstadt/gobd-kern/dateityp";
import { cfbRootEntryNames } from "./cfb.ts";
import { isPst, MBOX_MIME_TYPE, PST_MIME_TYPE } from "./mail-archive.ts";
import { isDatedMbox } from "./mbox-start.ts";
import { detectOfficeMimeType } from "./office.ts";

/** Ältere Office-Formate: Word, Excel und PowerPoint bis 2003 (Compound File) und RTF */
export const LEGACY_OFFICE_MIME_TYPES = {
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  rtf: "application/rtf",
} as const;

/** Kopf einer Compound File (MS-CFB 2.2) */
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Welche Anwendung die Compound File schrieb, an ihrem Hauptstream unter der Wurzel ([MS-DOC], [MS-XLS], [MS-PPT]) */
function detectLegacyOfficeMimeType(bytes: Uint8Array): string | null {
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "{\\rtf")
    return LEGACY_OFFICE_MIME_TYPES.rtf;
  if (bytes.length < 512 || CFB.some((b, i) => bytes[i] !== b)) return null;
  const names = cfbRootEntryNames(bytes) ?? [];
  if (names.includes("WordDocument")) return LEGACY_OFFICE_MIME_TYPES.doc;
  if (names.includes("Workbook") || names.includes("Book")) return LEGACY_OFFICE_MIME_TYPES.xls;
  if (names.includes("PowerPoint Document")) return LEGACY_OFFICE_MIME_TYPES.ppt;
  return null;
}

/**
 * Typ einer Datei an ihrem Inhalt: zuerst, was der GoBD-Kern kennt (PDF, Bilder, XML), dann Office-Dateien (neu und
 * alt) und Mailarchive (Outlook, MBOX), dann reiner Text (gültiges UTF-8 ohne Steuerzeichen). Die Endung zählt nicht, sie
 * lässt sich frei wählen.
 */
export function detectMimeType(bytes: Uint8Array, fallback = "application/octet-stream"): string {
  const detected = sniff(bytes)?.mimeType;
  if (detected) return detected;
  if (isPst(bytes)) return PST_MIME_TYPE;
  if (isDatedMbox(bytes)) return MBOX_MIME_TYPE;
  const office = detectOfficeMimeType(bytes);
  if (office) return office;
  const legacy = detectLegacyOfficeMimeType(bytes);
  if (legacy) return legacy;
  if (isText(bytes)) return "text/plain";
  return fallback;
}

function isText(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  const sample = bytes.subarray(0, 64 * 1024);
  try {
    // fatal: ungültiges UTF-8 wirft; am Ende der Probe darf ein Zeichen abgeschnitten sein
    new TextDecoder("utf-8", { fatal: true }).decode(
      sample.length < bytes.length ? sample.subarray(0, sample.length - 4) : sample,
    );
  } catch {
    return false;
  }
  // Steuerzeichen außer Tabulator, Zeilenumbruch, Wagenrücklauf und Seitenvorschub: dann ist es keine Textdatei
  for (const b of sample) if (b < 9 || (b > 13 && b < 32 && b !== 27)) return false;
  return true;
}
