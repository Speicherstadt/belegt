import { createHash } from "node:crypto";
import { PSTFile, PSTFolder, PSTMessage } from "pst-extractor";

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
// Über Buffer, weil encodeURIComponent bei einem halben Surrogatpaar wirft
const encodeFileName = (n: string) =>
  `filename*=UTF-8''${encodeURIComponent(Buffer.from(n.replace(/[\r\n"]/g, "_")).toString())}`;

const formatDate = (d: Date | null) => (d ? d.toUTCString().replace("GMT", "+0000") : null);

function transportHeaders(raw: string): string[] {
  // Fortsetzungszeilen beginnen mit Leerraum; sie gehören zur Zeile davor
  const lines = raw.replace(/\r?\n(?=[ \t])/g, "\r\n").split(/\r?\n(?![ \t])/);
  return lines.filter((z) => z.includes(":") && !MIME_HEADER.test(z.slice(0, z.indexOf(":")).trim()));
}

/** Feld je Art des Empfängers (PidTagRecipientType: 1 An, 2 Kopie, 3 Blindkopie; darüber stehen Merker) */
const RECIPIENT_FIELDS = { 2: "Cc", 3: "Bcc" } as Record<number, "Cc" | "Bcc">;

function headersFromFields(m: PSTMessage): string[] {
  const recipients = Array.from({ length: m.numberOfRecipients }, (_, i) => m.getRecipient(i)).flatMap((r) => {
    const address = r?.smtpAddress || r?.emailAddress;
    return r && address ? [{ feld: RECIPIENT_FIELDS[r.recipientType & 0xf] ?? "To", adresse: address }] : [];
  });
  const zeile = (feld: "To" | "Cc" | "Bcc") => {
    const adressen = recipients.filter((e) => e.feld === feld).map((e) => e.adresse);
    return adressen.length ? [`${feld}: ${adressen.join(", ")}`] : [];
  };
  return [
    `From: ${headerValue(m.senderName || "")} <${m.senderEmailAddress || "unbekannt@invalid"}>`,
    ...zeile("To"),
    ...zeile("Cc"),
    ...zeile("Bcc"),
    `Subject: ${headerValue(m.subject || "")}`,
    ...(formatDate(m.clientSubmitTime ?? m.messageDeliveryTime)
      ? [`Date: ${formatDate(m.clientSubmitTime ?? m.messageDeliveryTime)}`]
      : []),
    ...(m.internetMessageId ? [`Message-ID: ${m.internetMessageId}`] : []),
  ];
}

/** So tief dürfen Nachrichten ineinander stecken; was tiefer liegt, zählt als nicht gelesen */
const MAX_DEPTH = 10;

/** Die Dateien einer Mail, eine angehängte Nachricht als .eml. Was keinen Inhalt hat, meldet unlesbar */
function readAttachments(m: PSTMessage, unlesbar: Unlesbar, tiefe: number): { name: string; bytes: Uint8Array }[] {
  return Array.from({ length: m.numberOfAttachments }, (_, i) => i).flatMap((i) => {
    const a = m.getAttachment(i);
    const stream = a.fileInputStream;
    if (stream) {
      const bytes = Buffer.alloc(stream.length.toNumber());
      stream.readCompletely(bytes);
      return [{ name: a.longFilename || a.filename || `anhang-${i + 1}`, bytes }];
    }
    const nachricht = tiefe < MAX_DEPTH ? versuchen(() => a.embeddedPSTMessage, skip) : null;
    const eml = nachricht && versuchen(() => emlFromPst(nachricht, unlesbar, tiefe + 1), skip);
    if (eml) return [{ name: `${nachricht.subject || "Nachricht"}.eml`, bytes: eml }];
    // Ein OLE-Objekt, nur ein Verweis auf eine Datei oder beschädigt
    unlesbar(1);
    return [];
  });
}

/** Die .eml einer Mail aus der PST; Anhänge, die sich nicht übernehmen lassen, meldet unlesbar */
export function emlFromPst(m: PSTMessage, unlesbar: Unlesbar = skip, tiefe = 0): Uint8Array {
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
  const attachments = readAttachments(m, unlesbar, tiefe);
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

/** Meldet, wie viele Mails, Ordner oder Anhänge Belegt nicht übernehmen konnte */
export type Unlesbar = (anzahl: number) => void;

/** Arten von Knoten (PSTUtil.NID_TYPE_…); ein Suchordner nennt nur Mails, die in anderen Ordnern liegen */
const NORMAL_FOLDER = 2;
const SEARCH_FOLDER = 3;
const MESSAGE = 4;
/** Ordner für Termine, Kontakte und anderes, das Belegt nicht übernimmt; dort fehlt auch nichts */
const NOT_MAIL = /^IPF\.(Appointment|Contact|Task|Journal|StickyNote|Configuration)\b/i;

/** Einträge, die Belegt nicht übernimmt: Termine, Kontakte, Aufgaben, Notizen, Feeds und Einstellungen von Outlook */
const NOT_MAIL_ITEM =
  /^IPM\.(Appointment|Contact|DistList|AbchPerson|Task|Activity|StickyNote|Configuration|Microsoft|Post\.Rss|OLE\.CLASS)\b/i;
/** Mails, Berichte (unzustellbar, gelesen), Besprechungs- und Aufgabenanfragen; Groß- und Kleinschreibung zählt nicht */
const MAIL_ITEM = /^(REPORT|IPM\.(Note|Post|Schedule|TaskRequest|Sharing|Recall|Outlook\.Recall))(\.|$)/i;

function versuchen<T>(lesen: () => T, unlesbar: Unlesbar): T | null {
  try {
    return lesen();
  } catch {
    unlesbar(1);
    return null;
  }
}

const skip = () => {};

/** Was im Verzeichnis der Datei (dem Descriptor-Baum) unter einem Ordner steht; leer, wenn es nicht lesbar ist */
function childNodes(pst: PSTFile, folder: PSTFolder, type: number) {
  const nodes = versuchen(() => pst.getChildDescriptorTree().get(folder.descriptorNodeId.toNumber()), skip) ?? [];
  return nodes.filter((n) => folder.getNodeType(n.descriptorIdentifier) === type);
}

/**
 * Die Einträge aus der Tabelle des Ordners; sie endet, wo pst-extractor eine Zeile nicht lesen kann. Liest es an der
 * falschen Stelle, kann dort die Kennung eines Ordners oder eines anderen Knotens stehen; das ist kein Eintrag
 */
function* tableItems(folder: PSTFolder): Generator<PSTMessage> {
  for (;;) {
    const item = versuchen(() => folder.getNextChild() as PSTMessage | null, skip);
    if (!item) return;
    if (versuchen(() => item.getNodeType(), skip) === MESSAGE) yield item;
  }
}

/** Ob der Eintrag laut Datei in einem anderen, vorhandenen Ordner liegt; ist das nicht lesbar, gilt er als eigener */
const isForeign = (pst: PSTFile, folder: PSTFolder, item: PSTMessage) =>
  versuchen(() => {
    const own = folder.descriptorNodeId.toNumber();
    const parent = pst.getDescriptorIndexNode(item.descriptorNodeId).parentDescriptorIndexIdentifier;
    if (parent === own || folder.getNodeType(parent) !== NORMAL_FOLDER) return false;
    // Wirft, wenn es den Ordner nicht gibt
    pst.getDescriptorIndexNode(folder.descriptorNodeId.add(parent - own));
    return true;
  }, skip) ?? false;

/**
 * Jeder lesbare Eintrag eines Ordners, einmal; was fehlt, meldet unlesbar. Zuerst gilt die Tabelle des Ordners.
 * pst-extractor rechnet darin mit Blöcken fester Größe; neuere OST haben größere, und die Liste endet dort nach dem
 * ersten Block. Darum ergänzt das Verzeichnis der Datei, was die Tabelle nicht hergibt. Nennen beide zusammen mehr
 * Einträge als der Ordner selbst, können Reste gelöschter Mails darunter sein, oder die Anzahl im Ordner stimmt nicht;
 * dann bleibt es bei der Tabelle, und die übrigen Einträge zählen als nicht gelesen. Nennt die Tabelle eine Mail aus
 * einem anderen Ordner, kommt sie mit, zählt hier aber nicht; sonst verdeckte sie eine, die fehlt
 */
export function* folderItems(pst: PSTFile, folder: PSTFolder, unlesbar: Unlesbar): Generator<PSTMessage> {
  if (folder.getNodeType() === SEARCH_FOLDER) return;
  const count = versuchen(() => folder.contentCount, unlesbar) ?? 0;
  const seen = new Set<number>();
  const foreign = new Set<number>();
  for (const item of tableItems(folder)) {
    const id = item.descriptorNodeId.toNumber();
    if (!seen.has(id)) yield item;
    seen.add(id);
    if (isForeign(pst, folder, item)) foreign.add(id);
  }
  const rest = new Map(
    childNodes(pst, folder, MESSAGE)
      .filter((n) => !seen.has(n.descriptorIdentifier))
      .map((n) => [n.descriptorIdentifier, n]),
  );
  const known = seen.size - foreign.size + rest.size;
  for (const [id, node] of known > count ? [] : rest) {
    const item = versuchen(() => new PSTMessage(pst, node), skip);
    if (!item) continue;
    seen.add(id);
    yield item;
  }
  // Was sich nicht laden ließ, zeigt nur der Unterschied zur Anzahl
  const missing = Math.max(count, known) - (seen.size - foreign.size);
  if (missing > 0 && !versuchen(() => NOT_MAIL.test(folder.containerClass), skip)) unlesbar(missing);
}

/** Die Unterordner nach der Tabelle des Ordners; ist sie nicht lesbar, nach dem Verzeichnis der Datei */
function subfolders(pst: PSTFile, folder: PSTFolder, unlesbar: Unlesbar): PSTFolder[] {
  const nodes = childNodes(pst, folder, NORMAL_FOLDER);
  const listed = versuchen(() => (folder.hasSubfolders ? folder.getSubFolders() : []), skip);
  if (listed) {
    const ids = new Set(listed.map((f) => f.descriptorNodeId.toNumber()));
    const missing = nodes.filter((n) => !ids.has(n.descriptorIdentifier)).length;
    if (missing) unlesbar(missing);
    return listed;
  }
  if (!nodes.length) unlesbar(1);
  return nodes.flatMap((n) => versuchen(() => new PSTFolder(pst, n), unlesbar) ?? []);
}

/** Liest jeden Ordner einmal, auch wenn eine beschädigte Datei ihn an mehreren Stellen nennt */
function* walkFolder(
  pst: PSTFile,
  folder: PSTFolder,
  unlesbar: Unlesbar,
  progress: () => void,
  visited = new Set<number>(),
): Generator<PSTMessage> {
  const id = folder.descriptorNodeId.toNumber();
  if (visited.has(id)) return;
  visited.add(id);
  for (const u of subfolders(pst, folder, unlesbar)) yield* walkFolder(pst, u, unlesbar, progress, visited);
  const mailOrdner = !versuchen(() => NOT_MAIL.test(folder.containerClass), skip);
  for (const m of folderItems(pst, folder, unlesbar)) {
    progress();
    const art = versuchen(() => m.messageClass ?? "", unlesbar);
    if (art === null || NOT_MAIL_ITEM.test(art)) continue;
    if (MAIL_ITEM.test(art)) yield m;
    // Unbekannt: lieber zählen als still auslassen
    else if (mailOrdner) unlesbar(1);
  }
}

export { isPst as istPst } from "../mail-archive.ts";

/**
 * Jede Mail der PST als .eml; was sich nicht lesen lässt, meldet unlesbar, die übrigen Mails kommen trotzdem. progress
 * läuft bei jedem Eintrag, auch bei einem Termin. Liest ohne Pause; der Server nimmt deshalb pstMailsInChild
 */
export function* readPstMessages(
  bytes: Uint8Array,
  unlesbar: Unlesbar = skip,
  progress: () => void = skip,
): Generator<Uint8Array> {
  const pst = versuchen(() => new PSTFile(Buffer.from(bytes)), unlesbar);
  if (!pst) return;
  try {
    const wurzel = versuchen(() => pst.getRootFolder(), unlesbar);
    if (!wurzel) return;
    for (const m of walkFolder(pst, wurzel, unlesbar, progress)) {
      const eml = versuchen(() => emlFromPst(m, unlesbar), unlesbar);
      if (eml) yield eml;
    }
  } finally {
    pst.close();
  }
}
