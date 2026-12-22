import { randomBytes } from "node:crypto";
import {
  BOOLEAN,
  childElements,
  type DerElement,
  element,
  GENERALIZED_TIME,
  INTEGER,
  integer,
  NULL,
  OCTET_STRING,
  oid,
  oidText,
  readElement,
  SEQUENCE,
} from "./der.ts";

/**
 * Zeitstempel nach RFC 3161: Belegt schickt den SHA-256 eines Werts an einen Zeitstempeldienst (TSA) und bekommt ein
 * von ihm signiertes Token zurück, das Wert und Zeit bindet. Belegt prüft, dass das Token zur Anfrage passt (Hash,
 * Nonce, Status); die Signatur prüft, wer das Token später vorlegt, etwa mit `openssl ts -verify` (docs/pruefung.md).
 */

const SHA256 = "2.16.840.1.101.3.4.2.1";
const TST_INFO = "1.2.840.113549.1.9.16.1.4";

export interface TimestampToken {
  /** Das ganze Token (CMS SignedData, DER) */
  token: Uint8Array;
  /** Zeit laut Dienst (genTime) */
  time: Date;
  serialNumber: string;
}

/** TimeStampReq (RFC 3161, 2.4.1) mit Nonce, Zertifikat des Dienstes im Token erbeten */
export function createTimestampRequest(hash: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("SHA-256 erwartet");
  return element(
    SEQUENCE,
    integer(Uint8Array.of(1)),
    element(SEQUENCE, element(SEQUENCE, oid(SHA256), element(NULL)), element(OCTET_STRING, hash)),
    integer(nonce),
    element(BOOLEAN, Uint8Array.of(0xff)),
  );
}

const readInteger = (e: DerElement) =>
  Buffer.from(e.content)
    .toString("hex")
    .replace(/^(00)+(?=.)/, "");

/** GeneralizedTime wie 20261114103000Z oder 20261114103000.123Z */
function readTimestampTime(e: DerElement): Date {
  const t = Buffer.from(e.content).toString("ascii");
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d+))?Z$/.exec(t);
  if (!m) throw new Error(`Zeitstempel: Zeit nicht lesbar (${t})`);
  const time = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${(m[7] ?? "0").padEnd(3, "0").slice(0, 3)}Z`);
  // Ziffern allein reichen nicht: Monat 13 oder Stunde 25 ergäben ein ungültiges Datum
  if (Number.isNaN(time.getTime())) throw new Error(`Zeitstempel: Zeit nicht lesbar (${t})`);
  return time;
}

/** Liest die Antwort (TimeStampResp), prüft Status, Hash und Nonce und gibt das Token zurück */
export function readTimestampResponse(response: Uint8Array, hash: Uint8Array, nonce: Uint8Array): TimestampToken {
  const resp = readElement(response);
  const [status, token] = childElements(resp);
  const code = status ? childElements(status)[0] : undefined;
  if (!code || code.tag !== INTEGER) throw new Error("Zeitstempel: Antwort nicht lesbar");
  const value = code.content[code.content.length - 1];
  // 0 granted, 1 grantedWithMods; alles andere ist eine Ablehnung (RFC 3161, 2.4.2)
  if (code.content.length !== 1 || (value !== 0 && value !== 1))
    throw new Error(`Zeitstempel abgelehnt (Status ${value})`);
  if (!token) throw new Error("Zeitstempel: kein Token");

  // ContentInfo → [0] SignedData → encapContentInfo → [0] OCTET STRING mit TSTInfo
  const [type, explicit] = childElements(token);
  if (!type || !explicit) throw new Error("Zeitstempel: Token nicht lesbar");
  const signedData = childElements(explicit)[0]!;
  const encap = childElements(signedData).find(
    (k) => k.tag === SEQUENCE && childElements(k)[0] && oidText(childElements(k)[0]!) === TST_INFO,
  );
  if (!encap) throw new Error("Zeitstempel: kein TSTInfo");
  const octets = childElements(childElements(encap)[1]!)[0]!;
  const tstInfo = childElements(readElement(octets.content));
  const [, , imprint, serial, genTime, ...rest] = tstInfo;
  if (!imprint || !serial || !genTime || genTime.tag !== GENERALIZED_TIME)
    throw new Error("Zeitstempel: TSTInfo unvollständig");
  const [algorithm, hashed] = childElements(imprint);
  if (
    !algorithm ||
    oidText(childElements(algorithm)[0]!) !== SHA256 ||
    !hashed ||
    !Buffer.from(hashed.content).equals(hash)
  )
    throw new Error("Zeitstempel: gilt nicht für diesen Hash");
  const n = rest.find((k) => k.tag === INTEGER);
  if (
    !n ||
    readInteger(n) !==
      Buffer.from(nonce)
        .toString("hex")
        .replace(/^(00)+(?=.)/, "")
  )
    throw new Error("Zeitstempel: Nonce passt nicht");
  return { token: token.raw, time: readTimestampTime(genTime), serialNumber: readInteger(serial) };
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Fragt den Dienst unter `url` nach einem Zeitstempel für `hash` */
export async function requestTimestamp(
  url: string,
  hash: Uint8Array,
  fetchResponse: Fetch = fetch,
): Promise<TimestampToken> {
  const nonce = randomBytes(8);
  const res = await fetchResponse(url, {
    method: "POST",
    headers: { "content-type": "application/timestamp-query", accept: "application/timestamp-reply" },
    body: new Uint8Array(createTimestampRequest(hash, nonce)),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Zeitstempel: Antwort ${res.status}`);
  return readTimestampResponse(new Uint8Array(await res.arrayBuffer()), hash, nonce);
}
