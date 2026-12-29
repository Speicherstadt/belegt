import { type FileHandle, open } from "node:fs/promises";
import { Inflate } from "fflate";

/*
 * ZIP lesen, ohne es ganz in den Speicher zu laden: das zentrale Verzeichnis am Ende (APPNOTE.TXT 4.3.12 ff., mit
 * ZIP64 nach 4.3.14 und 4.5.3), dann je Eintrag nur seine Bytes. Ein Export von Paperless-ngx schreibt Python mit
 * zipfile, ohne Angabe DEFLATE (src/documents/management/commands/document_exporter.py, --zip-compression); andere
 * Verfahren und verschlüsselte Einträge lehnt Belegt ab. Gegen ZIP-Bomben (Muster wie server/documents/office.ts): Jeder
 * Eintrag hat eine Obergrenze, entpackt wird höchstens so viel, wie das Verzeichnis angibt, und mehr bricht ab.
 */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  /** Lage des lokalen Kopfs */
  offset: number;
  encrypted: boolean;
}

export interface ZipArchive {
  entries: Map<string, ZipEntry>;
  /** Die entpackten Bytes eines Eintrags; wirft bei mehr als limit Bytes oder mehr als angegeben */
  read(name: string, limit: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Mehr Einträge hat kein Export, den Belegt annimmt (Original, Vorschaubild, Archivversion und Manifest je Dokument) */
const MAX_ENTRIES = 4_000_000;

const u16 = (b: Buffer, i: number) => b.readUInt16LE(i);
const u32 = (b: Buffer, i: number) => b.readUInt32LE(i);
const u64 = (b: Buffer, i: number) => {
  const n = b.readBigUInt64LE(i);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("ZIP: Angabe zu groß");
  return Number(n);
};

async function readAt(h: FileHandle, offset: number, length: number): Promise<Buffer> {
  const b = Buffer.alloc(length);
  const { bytesRead } = await h.read(b, 0, length, offset);
  if (bytesRead !== length) throw new Error("ZIP: Datei endet vorzeitig");
  return b;
}

/** Ende des zentralen Verzeichnisses: Lage, Größe und Zahl der Einträge, mit ZIP64 */
async function readDirectoryEnd(h: FileHandle, fileSize: number) {
  // Das Ende ist 22 Bytes lang, dazu ein Kommentar bis 65535 Bytes
  const length = Math.min(fileSize, 22 + 65535);
  const directoryEnd = await readAt(h, fileSize - length, length);
  let i = directoryEnd.length - 22;
  while (i >= 0 && u32(directoryEnd, i) !== 0x06054b50) i--;
  if (i < 0) throw new Error("Kein ZIP-Archiv");
  let entryCount = u16(directoryEnd, i + 10);
  let size = u32(directoryEnd, i + 12);
  let offset = u32(directoryEnd, i + 16);
  const position = fileSize - length + i;
  // ZIP64: Locator 20 Bytes vor dem Ende, er zeigt auf das ZIP64-Ende
  if (position >= 20) {
    const locator = await readAt(h, position - 20, 20);
    if (u32(locator, 0) === 0x07064b50) {
      const z64 = await readAt(h, u64(locator, 8), 56);
      if (u32(z64, 0) !== 0x06064b50) throw new Error("ZIP: ZIP64-Ende fehlt");
      entryCount = u64(z64, 32);
      size = u64(z64, 40);
      offset = u64(z64, 48);
    }
  }
  if (offset + size > fileSize) throw new Error("ZIP: Verzeichnis liegt außerhalb der Datei");
  // Jeder Eintrag im Verzeichnis braucht mindestens 46 Bytes: mehr kann die Datei nicht enthalten
  if (entryCount > MAX_ENTRIES || entryCount * 46 > size) throw new Error("ZIP: zu viele Einträge");
  return { entryCount, size, offset };
}

/** ZIP64-Zusatzfeld (ID 1): ersetzt die Angaben, die im Verzeichnis 0xFFFFFFFF sind, in dieser Reihenfolge */
function zip64(extra: Buffer, e: { size: number; compressedSize: number; offset: number }) {
  let i = 0;
  while (i + 4 <= extra.length) {
    const id = u16(extra, i);
    const length = u16(extra, i + 2);
    if (id === 1) {
      let j = i + 4;
      if (e.size === 0xffffffff) {
        e.size = u64(extra, j);
        j += 8;
      }
      if (e.compressedSize === 0xffffffff) {
        e.compressedSize = u64(extra, j);
        j += 8;
      }
      if (e.offset === 0xffffffff) e.offset = u64(extra, j);
      return;
    }
    i += 4 + length;
  }
}

function parseDirectory(b: Buffer, entryCount: number): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>();
  let i = 0;
  for (let n = 0; n < entryCount; n++) {
    if (i + 46 > b.length || u32(b, i) !== 0x02014b50) throw new Error("ZIP: Verzeichnis beschädigt");
    const flags = u16(b, i + 8);
    const nameLength = u16(b, i + 28);
    const extraLength = u16(b, i + 30);
    const commentLength = u16(b, i + 32);
    // Bit 11: Name in UTF-8; sonst CP437, für die Namen eines Exports (ASCII und UTF-8) genügt latin1 als Rückfall
    const name = b.toString(flags & 0x800 ? "utf8" : "latin1", i + 46, i + 46 + nameLength);
    const e: ZipEntry = {
      name,
      method: u16(b, i + 10),
      compressedSize: u32(b, i + 20),
      size: u32(b, i + 24),
      offset: u32(b, i + 42),
      encrypted: (flags & 1) === 1,
    };
    zip64(b.subarray(i + 46 + nameLength, i + 46 + nameLength + extraLength), e);
    if (!name.endsWith("/")) entries.set(name, e);
    i += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Entpackt DEFLATE in Stücken und bricht ab, sobald mehr herauskommt als erlaubt */
function inflateEntry(data: Uint8Array, expected: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const inflate = new Inflate((chunk) => {
    length += chunk.length;
    if (length > expected) throw new Error("ZIP-Eintrag größer als angegeben (ZIP-Bombe?)");
    chunks.push(chunk);
  });
  const CHUNK_SIZE = 64 * 1024;
  for (let i = 0; i < data.length; i += CHUNK_SIZE) {
    inflate.push(data.subarray(i, i + CHUNK_SIZE), i + CHUNK_SIZE >= data.length);
  }
  if (length !== expected) throw new Error("ZIP-Eintrag unvollständig");
  const result = new Uint8Array(length);
  let pos = 0;
  for (const t of chunks) {
    result.set(t, pos);
    pos += t.length;
  }
  return result;
}

/** Öffnet ein ZIP auf der Platte und liest sein Verzeichnis */
export async function openZip(path: string): Promise<ZipArchive> {
  const h = await open(path, "r");
  try {
    const { size } = await h.stat();
    const directoryEnd = await readDirectoryEnd(h, size);
    const entries = parseDirectory(await readAt(h, directoryEnd.offset, directoryEnd.size), directoryEnd.entryCount);
    return {
      entries: entries,
      async read(name, limit) {
        const e = entries.get(name);
        if (!e) throw new Error(`Datei fehlt im Export: ${name}`);
        if (e.encrypted) throw new Error(`Verschlüsselt: ${name}`);
        // DEFLATE wird nie viel größer als sein Inhalt; ein größerer Eintrag ist kaputt oder präpariert
        if (e.size > limit || e.compressedSize > limit + 1024 * 1024)
          throw new Error(`Zu groß (${e.size} Bytes): ${name}`);
        if (e.method !== 0 && e.method !== 8)
          throw new Error(`Kompression ${e.method} nicht unterstützt (Export mit --zip-compression deflated): ${name}`);
        const header = await readAt(h, e.offset, 30);
        if (u32(header, 0) !== 0x04034b50) throw new Error(`ZIP: lokaler Kopf fehlt: ${name}`);
        const start = e.offset + 30 + u16(header, 26) + u16(header, 28);
        if (start + e.compressedSize > size) throw new Error(`ZIP: Eintrag liegt außerhalb der Datei: ${name}`);
        const data = await readAt(h, start, e.compressedSize);
        if (e.method === 0) {
          if (e.compressedSize !== e.size) throw new Error(`ZIP: Größen passen nicht: ${name}`);
          return new Uint8Array(data);
        }
        return inflateEntry(data, e.size);
      },
      close: () => h.close(),
    };
  } catch (err) {
    await h.close();
    throw err;
  }
}
