import { createHash } from "node:crypto";
import { PSTFile, PSTFolder, PSTMessage } from "pst-extractor";

/**
 * Outlook-Datendateien (PST, OST): Outlook speichert Mails nicht als MIME, sondern als Felder. Belegt baut aus jeder
 * Mail eine .eml: die Kopfzeilen aus dem Transport (die Originale, wie sie ankamen), sonst aus den Feldern, dazu Text,
 * HTML und Anhänge. Maßgeblich ist die PST selbst, die als eigenes Dokument unverändert im Archiv liegt (importieren).
 */

/** Kopfzeilen, die zur MIME-Struktur gehören; Belegt baut sie neu, alle anderen bleiben, wie sie ankamen */
const MIME_KOPF = /^(content-[a-z-]+|mime-version)$/i;

const b64 = (b: Uint8Array | string) =>
  Buffer.from(b)
    .toString("base64")
    .replace(/.{76}(?=.)/g, "$&\r\n");

/** Ein Wort nach RFC 2047, wenn es nicht nur aus ASCII besteht */
const kopfwert = (t: string) =>
  /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t.replace(/[\r\n]+/g, " ")).toString("base64")}?=`;

/** Dateiname nach RFC 2231 */
// Über Buffer, weil encodeURIComponent bei einem halben Surrogatpaar wirft
const dateiname = (n: string) =>
  `filename*=UTF-8''${encodeURIComponent(Buffer.from(n.replace(/[\r\n"]/g, "_")).toString())}`;

const datum = (d: Date | null) => (d ? d.toUTCString().replace("GMT", "+0000") : null);

function kopfAusTransport(roh: string): string[] {
  // Fortsetzungszeilen beginnen mit Leerraum; sie gehören zur Zeile davor
  const zeilen = roh.replace(/\r?\n(?=[ \t])/g, "\r\n").split(/\r?\n(?![ \t])/);
  return zeilen.filter((z) => z.includes(":") && !MIME_KOPF.test(z.slice(0, z.indexOf(":")).trim()));
}

function kopfAusFeldern(m: PSTMessage): string[] {
  const empfaenger: string[] = [];
  for (let i = 0; i < m.numberOfRecipients; i++) {
    const r = m.getRecipient(i);
    const adresse = r?.smtpAddress || r?.emailAddress;
    if (adresse) empfaenger.push(adresse);
  }
  return [
    `From: ${kopfwert(m.senderName || "")} <${m.senderEmailAddress || "unbekannt@invalid"}>`,
    ...(empfaenger.length ? [`To: ${empfaenger.join(", ")}`] : []),
    `Subject: ${kopfwert(m.subject || "")}`,
    ...(datum(m.clientSubmitTime ?? m.messageDeliveryTime)
      ? [`Date: ${datum(m.clientSubmitTime ?? m.messageDeliveryTime)}`]
      : []),
    ...(m.internetMessageId ? [`Message-ID: ${m.internetMessageId}`] : []),
  ];
}

function anhaenge(m: PSTMessage): { name: string; bytes: Buffer }[] {
  const liste: { name: string; bytes: Buffer }[] = [];
  for (let i = 0; i < m.numberOfAttachments; i++) {
    const a = m.getAttachment(i);
    const strom = a.fileInputStream;
    // Eingebettete Nachrichten und OLE-Objekte haben keinen Dateistrom
    if (!strom) continue;
    const bytes = Buffer.alloc(strom.length.toNumber());
    strom.readCompletely(bytes);
    liste.push({ name: a.longFilename || a.filename || `anhang-${i + 1}`, bytes });
  }
  return liste;
}

/** Die .eml einer Mail aus der PST */
export function emlAusPst(m: PSTMessage): Uint8Array {
  const kopf = m.transportMessageHeaders?.trim() ? kopfAusTransport(m.transportMessageHeaders) : kopfAusFeldern(m);
  // Grenzen aus dem Inhalt, nicht zufällig: Dieselbe Mail ergibt so dieselbe .eml, und ein zweiter Import erkennt sie
  const kennung = createHash("sha256")
    .update(`${kopf.join("\n")}\0${m.body ?? ""}\0${m.bodyHTML ?? ""}`)
    .digest("hex")
    .slice(0, 24);
  const grenze = (() => {
    let n = 0;
    return () => `belegt-${kennung}-${++n}`;
  })();
  const text = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(m.body ?? "")}`;
  const html = m.bodyHTML?.trim()
    ? `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(m.bodyHTML)}`
    : null;
  let koerper = text;
  if (html) {
    const g = grenze();
    koerper = `Content-Type: multipart/alternative; boundary="${g}"\r\n\r\n--${g}\r\n${text}\r\n--${g}\r\n${html}\r\n--${g}--`;
  }
  const dateien = anhaenge(m);
  if (dateien.length) {
    const g = grenze();
    const teile = dateien.map(
      (d) =>
        `Content-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; ${dateiname(d.name)}\r\n\r\n${b64(d.bytes)}`,
    );
    koerper = `Content-Type: multipart/mixed; boundary="${g}"\r\n\r\n--${g}\r\n${koerper}\r\n${teile.map((t) => `--${g}\r\n${t}\r\n`).join("")}--${g}--`;
  }
  return Buffer.from(`${[...kopf, "MIME-Version: 1.0"].join("\r\n")}\r\n${koerper}\r\n`);
}

/** Meldet, wie viele Mails oder Ordner Belegt nicht lesen konnte */
export type Unlesbar = (anzahl: number) => void;

/** Arten von Knoten (PSTUtil.NID_TYPE_…); ein Suchordner nennt nur Mails, die in anderen Ordnern liegen */
const NORMAL_FOLDER = 2;
const SEARCH_FOLDER = 3;
const MESSAGE = 4;
/** Ordner für Termine, Kontakte und anderes, das Belegt nicht übernimmt; dort fehlt auch nichts */
const NOT_MAIL = /^IPF\.(Appointment|Contact|Task|Journal|StickyNote|Configuration)\b/i;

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
function* ordnerDurchgehen(
  pst: PSTFile,
  ordner: PSTFolder,
  unlesbar: Unlesbar,
  progress: () => void,
  visited = new Set<number>(),
): Generator<PSTMessage> {
  const id = ordner.descriptorNodeId.toNumber();
  if (visited.has(id)) return;
  visited.add(id);
  for (const u of subfolders(pst, ordner, unlesbar)) yield* ordnerDurchgehen(pst, u, unlesbar, progress, visited);
  // Nur Mails, keine Termine, Kontakte oder Aufgaben
  for (const m of folderItems(pst, ordner, unlesbar)) {
    progress();
    if (versuchen(() => m.messageClass?.startsWith("IPM.Note"), unlesbar)) yield m;
  }
}

export const istPst = (b: Uint8Array) =>
  b.length > 4 && b[0] === 0x21 && b[1] === 0x42 && b[2] === 0x44 && b[3] === 0x4e;

/**
 * Jede Mail der PST als .eml; was sich nicht lesen lässt, meldet unlesbar, die übrigen Mails kommen trotzdem. progress
 * läuft bei jedem Eintrag, auch bei einem Termin. Liest ohne Pause; der Server nimmt deshalb pstMailsInChild
 */
export function* pstMails(
  bytes: Uint8Array,
  unlesbar: Unlesbar = skip,
  progress: () => void = skip,
): Generator<Uint8Array> {
  const pst = versuchen(() => new PSTFile(Buffer.from(bytes)), unlesbar);
  if (!pst) return;
  try {
    const wurzel = versuchen(() => pst.getRootFolder(), unlesbar);
    if (!wurzel) return;
    for (const m of ordnerDurchgehen(pst, wurzel, unlesbar, progress)) {
      const eml = versuchen(() => emlAusPst(m), unlesbar);
      if (eml) yield eml;
    }
  } finally {
    pst.close();
  }
}
