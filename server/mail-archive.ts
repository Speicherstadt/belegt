import { sql } from "drizzle-orm";

/*
 * Ganze Mailarchive als Dokument: Outlook-Dateien (PST, OST) und MBOX. Darin stecken Mails, die Belegt jede für sich
 * archiviert und zeigt; die Datei selbst sehen nur Zugänge ohne Einschränkung (docs/mitarbeiter-mails.md#mailarchive).
 */

/** Typ einer Outlook-Datei; Dokumente von früher haben application/octet-stream, bei ihnen zählt die Endung */
export const PST_MIME_TYPE = "application/vnd.ms-outlook-pst";

/** Kopf einer Outlook-Datei: „!BDN“ ([MS-PST] 2.2.2.6) */
export const isPst = (b: Uint8Array) =>
  b.length > 4 && b[0] === 0x21 && b[1] === 0x42 && b[2] === 0x44 && b[3] === 0x4e;

/** Typ einer MBOX-Datei (RFC 4155); Dokumente von früher haben text/plain, bei ihnen zählt die Endung */
export const MBOX_MIME_TYPE = "application/mbox";

export const isMailArchive = (d: { mimeType: string; dateiname: string | null }): boolean =>
  [PST_MIME_TYPE, MBOX_MIME_TYPE].includes(d.mimeType) || /\.(pst|ost|mbox)$/i.test(d.dateiname ?? "");

/** Dasselbe am Namen in SQL, für die Spalte dateiname der Zeile sb_t */
const archiveName = sql`(lower(right(sb_t.dateiname, 4)) in ('.pst', '.ost') or lower(right(sb_t.dateiname, 5)) = '.mbox')`;

/** Zeile sb_t aus dokumente ist ein Mailarchiv */
export const isArchiveRow = sql`(sb_t.mime_type in (${PST_MIME_TYPE}, ${MBOX_MIME_TYPE}) or ${archiveName})`;

/**
 * Zeile sb_t aus mail_verweise: Die Mail hängt eine schon archivierte Datei unter dem Namen eines Archivs an; das
 * Dokument selbst kann anders heißen
 */
export const isArchiveReference = archiveName;

/** Antwort beim Hochladen durch einen Zugang mit eingeschränkter Sicht */
export const MAIL_ARCHIVE_UPLOAD =
  "Ganze Mailarchive (PST, OST, MBOX) nimmt nur der Inhaber auf; gib ihm die Datei. Danach siehst du die Mails daraus, die in deinem Sichtbereich liegen.";
