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

/** Typ einer MBOX-Datei (RFC 4155); Dokumente von früher haben text/plain, bei ihnen zählt die Endung */
export const MBOX_MIME_TYPE = "application/mbox";

/**
 * Anfang einer MBOX-Datei: eine Trennzeile „From “ mit Uhrzeit, danach die erste Kopfzeile. Strenger als beim Import
 * (server/mail/import.ts), denn hier darf ein Brief, der mit „From“ beginnt, kein Mailarchiv werden
 */
export const isMbox = (b: Uint8Array) =>
  /^(?:\r?\n)*From \S[^\r\n]*\d:\d\d[^\r\n]*\r?\n(?:>From |[!-9;-~]+:)/.test(
    Buffer.from(b.subarray(0, 4096)).toString("latin1"),
  );

export const isMailArchive = (d: { mimeType: string; dateiname: string | null }): boolean =>
  [PST_MIME_TYPE, MBOX_MIME_TYPE].includes(d.mimeType) || /\.(pst|ost|mbox)$/i.test(d.dateiname ?? "");

const archiveName = sql`(lower(right(dateiname, 4)) in ('.pst', '.ost') or lower(right(dateiname, 5)) = '.mbox')`;

/**
 * Dasselbe in SQL: die Archive und die Mails, die eine schon archivierte Datei unter dem Namen eines Archivs anhängen
 * (mail_verweise nennt den Namen in der Mail, das Dokument kann anders heißen)
 */
export const mailArchiveIds = sql`(select id from dokumente
    where mime_type in (${PST_MIME_TYPE}, ${MBOX_MIME_TYPE}) or ${archiveName}
  union all select mail_dokument_id from mail_verweise where ${archiveName})`;

/** Antwort beim Hochladen durch einen Zugang mit eingeschränkter Sicht */
export const MAIL_ARCHIVE_UPLOAD =
  "Ganze Mailarchive (PST, OST, MBOX) nimmt nur der Inhaber auf; gib ihm die Datei. Danach siehst du die Mails daraus, die in deinem Sichtbereich liegen.";
