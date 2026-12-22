import { createHash } from "node:crypto";
import { PSTFile, type PSTFolder, type PSTMessage } from "pst-extractor";

/**
 * Outlook-Datendateien (PST, OST): Outlook speichert Mails nicht als MIME, sondern als Felder. Belegt baut aus jeder
 * Mail eine .eml: die Kopfzeilen aus dem Transport (die Originale, wie sie ankamen), sonst aus den Feldern, dazu Text,
 * HTML und Anhänge. Maßgeblich ist die PST selbst, die als eigenes Dokument unverändert im Archiv liegt (importieren).
 */

/** Kopfzeilen, die zur MIME-Struktur gehören; Belegt baut sie neu, alle anderen bleiben, wie sie ankamen */
const MIME_HEADER = /^(content-[a-z-]+|mime-version)$/i;

const b64 = (b: Uint8Array | string) =>
  Buffer.from(b)
    .toString("base64")
    .replace(/.{76}(?=.)/g, "$&\r\n");

/** Ein Wort nach RFC 2047, wenn es nicht nur aus ASCII besteht */
const headerValue = (t: string) =>
  /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t.replace(/[\r\n]+/g, " ")).toString("base64")}?=`;

/** Dateiname nach RFC 2231 */
const encodeFileName = (n: string) => `filename*=UTF-8''${encodeURIComponent(n.replace(/[\r\n"]/g, "_"))}`;

const formatDate = (d: Date | null) => (d ? d.toUTCString().replace("GMT", "+0000") : null);

function transportHeaders(raw: string): string[] {
  // Fortsetzungszeilen beginnen mit Leerraum; sie gehören zur Zeile davor
  const lines = raw.replace(/\r?\n(?=[ \t])/g, "\r\n").split(/\r?\n(?![ \t])/);
  return lines.filter((z) => z.includes(":") && !MIME_HEADER.test(z.slice(0, z.indexOf(":")).trim()));
}

function headersFromFields(m: PSTMessage): string[] {
  const recipients: string[] = [];
  for (let i = 0; i < m.numberOfRecipients; i++) {
    const r = m.getRecipient(i);
    const address = r?.smtpAddress || r?.emailAddress;
    if (address) recipients.push(address);
  }
  return [
    `From: ${headerValue(m.senderName || "")} <${m.senderEmailAddress || "unbekannt@invalid"}>`,
    ...(recipients.length ? [`To: ${recipients.join(", ")}`] : []),
    `Subject: ${headerValue(m.subject || "")}`,
    ...(formatDate(m.clientSubmitTime ?? m.messageDeliveryTime)
      ? [`Date: ${formatDate(m.clientSubmitTime ?? m.messageDeliveryTime)}`]
      : []),
    ...(m.internetMessageId ? [`Message-ID: ${m.internetMessageId}`] : []),
  ];
}

function readAttachments(m: PSTMessage): { name: string; bytes: Buffer }[] {
  const attachments: { name: string; bytes: Buffer }[] = [];
  for (let i = 0; i < m.numberOfAttachments; i++) {
    const a = m.getAttachment(i);
    const stream = a.fileInputStream;
    // Eingebettete Nachrichten und OLE-Objekte haben keinen Dateistrom
    if (!stream) continue;
    const bytes = Buffer.alloc(stream.length.toNumber());
    stream.readCompletely(bytes);
    attachments.push({ name: a.longFilename || a.filename || `anhang-${i + 1}`, bytes });
  }
  return attachments;
}

/** Die .eml einer Mail aus der PST */
export function emlFromPst(m: PSTMessage): Uint8Array {
  const headers = m.transportMessageHeaders?.trim()
    ? transportHeaders(m.transportMessageHeaders)
    : headersFromFields(m);
  // Grenzen aus dem Inhalt, nicht zufällig: Dieselbe Mail ergibt so dieselbe .eml, und ein zweiter Import erkennt sie
  const id = createHash("sha256")
    .update(`${headers.join("\n")}\0${m.body ?? ""}\0${m.bodyHTML ?? ""}`)
    .digest("hex")
    .slice(0, 24);
  const nextBoundary = (() => {
    let n = 0;
    return () => `belegt-${id}-${++n}`;
  })();
  const text = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(m.body ?? "")}`;
  const html = m.bodyHTML?.trim()
    ? `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(m.bodyHTML)}`
    : null;
  let body = text;
  if (html) {
    const g = nextBoundary();
    body = `Content-Type: multipart/alternative; boundary="${g}"\r\n\r\n--${g}\r\n${text}\r\n--${g}\r\n${html}\r\n--${g}--`;
  }
  const attachments = readAttachments(m);
  if (attachments.length) {
    const g = nextBoundary();
    const parts = attachments.map(
      (d) =>
        `Content-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; ${encodeFileName(d.name)}\r\n\r\n${b64(d.bytes)}`,
    );
    body = `Content-Type: multipart/mixed; boundary="${g}"\r\n\r\n--${g}\r\n${body}\r\n${parts.map((t) => `--${g}\r\n${t}\r\n`).join("")}--${g}--`;
  }
  return Buffer.from(`${[...headers, "MIME-Version: 1.0"].join("\r\n")}\r\n${body}\r\n`);
}

function* walkFolder(folder: PSTFolder): Generator<PSTMessage> {
  if (folder.hasSubfolders) for (const u of folder.getSubFolders()) yield* walkFolder(u);
  if (folder.contentCount > 0) {
    for (let m: PSTMessage | null = folder.getNextChild(); m; m = folder.getNextChild()) {
      // Nur Mails, keine Termine, Kontakte oder Aufgaben
      if (m.messageClass?.startsWith("IPM.Note")) yield m;
    }
  }
}

export const isPst = (b: Uint8Array) =>
  b.length > 4 && b[0] === 0x21 && b[1] === 0x42 && b[2] === 0x44 && b[3] === 0x4e;

/** Jede Mail der PST als .eml */
export function* readPstMessages(bytes: Uint8Array): Generator<Uint8Array> {
  const pst = new PSTFile(Buffer.from(bytes));
  try {
    for (const m of walkFolder(pst.getRootFolder())) yield emlFromPst(m);
  } finally {
    pst.close();
  }
}
