import { sql } from "drizzle-orm";

/*
 * Ganze Mailarchive als Dokument: Outlook-Dateien (PST, OST) und MBOX. Darin stecken Mails, die Belegt jede für sich
 * archiviert und zeigt; die Datei selbst sehen nur Zugänge ohne Einschränkung (docs/zugaenge.md#mailarchive).
 */

/** Typ einer Outlook-Datei; Dokumente von früher haben application/octet-stream, bei ihnen zählt die Endung */
export const PST_MIME_TYPE = "application/vnd.ms-outlook-pst";

/** Kopf einer Outlook-Datei: „!BDN“ ([MS-PST] 2.2.2.6) */
export const isPst = (b: Uint8Array) =>
  b.length > 4 && b[0] === 0x21 && b[1] === 0x42 && b[2] === 0x44 && b[3] === 0x4e;

export const isMailArchive = (d: { mimeType: string; dateiname: string | null }): boolean =>
  d.mimeType === PST_MIME_TYPE || /\.(pst|ost|mbox)$/i.test(d.dateiname ?? "");

/** Dasselbe in SQL für die Zeile sb_t aus dokumente (server/zugang/sicht.ts) */
export const mailArchiveRow = sql`(sb_t.mime_type = ${PST_MIME_TYPE}
  or lower(right(sb_t.dateiname, 4)) in ('.pst', '.ost') or lower(right(sb_t.dateiname, 5)) = '.mbox')`;

/** Antwort beim Hochladen durch einen Zugang mit eingeschränkter Sicht */
export const MAIL_ARCHIVE_UPLOAD =
  "Ganze Mailarchive (PST, OST, MBOX) nimmt nur der Inhaber auf; gib ihm die Datei. Danach siehst du die Mails daraus, die in deinem Sichtbereich liegen.";
