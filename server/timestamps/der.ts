/**
 * Das Nötigste an DER (ITU-T X.690) für Zeitstempel nach RFC 3161: Elemente bauen und lesen. Kein allgemeiner
 * ASN.1-Parser; er kennt nur, was eine Anfrage und die Antwort eines Zeitstempeldienstes brauchen.
 */

export interface DerElement {
  tag: number;
  /** Inhalt ohne Tag und Länge */
  content: Uint8Array;
  /** Das ganze Element mit Tag und Länge */
  raw: Uint8Array;
}

function encodeLength(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) bytes.unshift(x & 0xff);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

export function element(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const content = Buffer.concat(parts);
  return Buffer.concat([Uint8Array.of(tag), encodeLength(content.length), content]);
}

export const SEQUENCE = 0x30;
export const SET = 0x31;
export const INTEGER = 0x02;
export const OCTET_STRING = 0x04;
export const NULL = 0x05;
export const OID = 0x06;
export const BOOLEAN = 0x01;
export const GENERALIZED_TIME = 0x18;

/** Eine Objektkennung wie 2.16.840.1.101.3.4.2.1 */
export function oid(text: string): Uint8Array {
  const [a = 0, b = 0, ...rest] = text.split(".").map(Number);
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const part: number[] = [];
    let x = n;
    do {
      part.unshift((x & 0x7f) | (part.length ? 0x80 : 0));
      x = Math.floor(x / 128);
    } while (x > 0);
    bytes.push(...part);
  }
  return element(OID, Uint8Array.from(bytes));
}

/** Eine nicht negative ganze Zahl aus Bytes (führende Null, wenn das höchste Bit gesetzt ist) */
export function integer(bytes: Uint8Array): Uint8Array {
  let b = Buffer.from(bytes);
  while (b.length > 1 && b[0] === 0 && (b[1]! & 0x80) === 0) b = b.subarray(1);
  return element(INTEGER, (b[0]! & 0x80) !== 0 ? Buffer.concat([Uint8Array.of(0), b]) : b);
}

/** Liest ein Element ab `pos`; wirft bei abgeschnittenen Daten */
export function readElement(bytes: Uint8Array, pos = 0): DerElement & { end: number } {
  if (pos + 2 > bytes.length) throw new Error("DER: zu kurz");
  const tag = bytes[pos]!;
  let length = bytes[pos + 1]!;
  let headerLength = 2;
  if (length & 0x80) {
    const n = length & 0x7f;
    if (n === 0 || n > 4 || pos + 2 + n > bytes.length) throw new Error("DER: ungültige Länge");
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + bytes[pos + 2 + i]!;
    headerLength += n;
  }
  const end = pos + headerLength + length;
  if (end > bytes.length) throw new Error("DER: abgeschnitten");
  return { tag, content: bytes.subarray(pos + headerLength, end), raw: bytes.subarray(pos, end), end: end };
}

/** Die Elemente in einer SEQUENCE oder einem SET */
export function childElements(e: { content: Uint8Array }): DerElement[] {
  const list: DerElement[] = [];
  for (let pos = 0; pos < e.content.length; ) {
    const k = readElement(e.content, pos);
    list.push(k);
    pos = k.end;
  }
  return list;
}

export function oidText(e: DerElement): string {
  const b = e.content;
  const parts = [Math.floor(b[0]! / 40), b[0]! % 40];
  let n = 0;
  for (const x of b.subarray(1)) {
    n = n * 128 + (x & 0x7f);
    if (!(x & 0x80)) {
      parts.push(n);
      n = 0;
    }
  }
  return parts.join(".");
}
