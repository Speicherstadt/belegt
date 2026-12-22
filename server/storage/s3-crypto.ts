import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  type DecipherGCM,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/*
 * Clientseitige Verschlüsselung für Originale in S3 (Envelope Encryption mit AES-256-GCM nach NIST SP 800-38D,
 * Pfad-Ableitung mit HKDF-SHA256 nach RFC 5869 und HMAC-SHA256 nach RFC 2104):
 *   Kopf (85 Bytes): Magie "BLGT\x01" (5) | Key-ID (8) | Wrap-IV (12) | Wrap-Tag (16) | Wrapped-DEK (32) | Daten-IV (12)
 *   danach:          Chiffretext (N Bytes) | Daten-Tag (16 Bytes)
 *
 * Jedes Objekt bekommt einen eigenen 256-Bit-Datenschlüssel (DEK), geschützt mit dem aktiven Hauptschlüssel (KEK).
 * Der gesamte Kopf geht als AAD in die Nutzdaten-Verschlüsselung ein; der Daten-Tag steht am Ende, damit die Prüfung
 * (dateiPruefen) gestreamt und mit konstantem Speicher entschlüsseln und hashen kann.
 */
const MAGIC = Buffer.from([0x42, 0x4c, 0x47, 0x54, 0x01]);
const KEY_ID_LENGTH = 8;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const DEK_LENGTH = 32;
const HEADER_LENGTH = MAGIC.length + KEY_ID_LENGTH + IV_LENGTH + TAG_LENGTH + DEK_LENGTH + IV_LENGTH;
const PATH_INFO = Buffer.from("belegt-s3-pfad-v1");

const codedError = (message: string, code: "S3_BESCHAEDIGT" | "S3_KEY_UNKNOWN") =>
  Object.assign(new Error(message), { code });

const keyIdFor = (kek: Buffer) => createHash("sha256").update(kek).digest().subarray(0, KEY_ID_LENGTH);

const BASE64_32 = /^[A-Za-z0-9+/]{43}=?$/;

/** Liest einen oder mehrere (mit Komma getrennte) 32-Byte-Schlüssel aus base64; der erste schreibt, alle lesen */
export function parseS3Keys(text: string): Buffer[] {
  const parts = text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0)
    throw new Error(
      "S3_SCHLUESSEL muss mindestens einen 32-Byte-Schlüssel (base64) enthalten, etwa aus openssl rand -base64 32",
    );
  return parts.map((b64) => {
    const k = BASE64_32.test(b64) ? Buffer.from(b64, "base64") : null;
    if (!k || k.length !== DEK_LENGTH || k.toString("base64").replace(/=+$/, "") !== b64.replace(/=+$/, ""))
      throw new Error(
        "Jeder Schlüssel in S3_SCHLUESSEL muss 32 Bytes lang sein (base64), etwa aus openssl rand -base64 32",
      );
    return k;
  });
}

/**
 * Leitet den Objekt-Hash per HMAC-SHA256 aus dem ältesten (letzten) Hauptschlüssel ab, damit beim Voranstellen eines
 * neuen Schlüssels für neue Objekte bestehende Pfade im Bucket stabil bleiben.
 */
export function s3PathHash(keys: Buffer[], sha256: string): string {
  const baseKey = keys.at(-1);
  if (!baseKey) throw new Error("S3_PFAD_HMAC erfordert S3_SCHLUESSEL");
  const pathKey = Buffer.from(hkdfSync("sha256", baseKey, Buffer.alloc(0), PATH_INFO, DEK_LENGTH));
  return createHmac("sha256", pathKey).update(sha256).digest("hex");
}

export function encryptS3Object(kek: Buffer, plaintext: Uint8Array): Buffer {
  const dek = randomBytes(DEK_LENGTH);
  const keyId = keyIdFor(kek);
  const wrapIv = randomBytes(IV_LENGTH);
  const wrapCipher = createCipheriv("aes-256-gcm", kek, wrapIv);
  wrapCipher.setAAD(Buffer.concat([MAGIC, keyId]));
  const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
  const wrapTag = wrapCipher.getAuthTag();

  const dataIv = randomBytes(IV_LENGTH);
  const header = Buffer.concat([MAGIC, keyId, wrapIv, wrapTag, wrappedDek, dataIv]);
  const dataCipher = createCipheriv("aes-256-gcm", dek, dataIv);
  dataCipher.setAAD(header);
  const ciphertext = Buffer.concat([dataCipher.update(plaintext), dataCipher.final()]);
  return Buffer.concat([header, ciphertext, dataCipher.getAuthTag()]);
}

function openHeader(keys: Buffer[], header: Buffer): { dek: Buffer; dataIv: Buffer } {
  if (header.length !== HEADER_LENGTH || !header.subarray(0, MAGIC.length).equals(MAGIC))
    throw codedError("Verschlüsseltes S3-Objekt ist beschädigt oder hat ein unbekanntes Format.", "S3_BESCHAEDIGT");

  const keyIdOffset = MAGIC.length;
  const wrapIvOffset = keyIdOffset + KEY_ID_LENGTH;
  const wrapTagOffset = wrapIvOffset + IV_LENGTH;
  const wrappedDekOffset = wrapTagOffset + TAG_LENGTH;
  const dataIvOffset = wrappedDekOffset + DEK_LENGTH;

  const keyId = header.subarray(keyIdOffset, wrapIvOffset);
  const wrapIv = header.subarray(wrapIvOffset, wrapTagOffset);
  const wrapTag = header.subarray(wrapTagOffset, wrappedDekOffset);
  const wrappedDek = header.subarray(wrappedDekOffset, dataIvOffset);
  const dataIv = header.subarray(dataIvOffset, HEADER_LENGTH);

  const kek = keys.find((k) => keyIdFor(k).equals(keyId));
  if (!kek) throw codedError("Kein passender S3_SCHLUESSEL zum Entschlüsseln dieses Objekts.", "S3_KEY_UNKNOWN");

  try {
    const unwrap = createDecipheriv("aes-256-gcm", kek, wrapIv, { authTagLength: TAG_LENGTH });
    unwrap.setAAD(header.subarray(0, MAGIC.length + KEY_ID_LENGTH));
    unwrap.setAuthTag(wrapTag);
    const dek = Buffer.concat([unwrap.update(wrappedDek), unwrap.final()]);
    return { dek, dataIv };
  } catch {
    throw codedError("Datenschlüssel des S3-Objekts ist beschädigt.", "S3_BESCHAEDIGT");
  }
}

export function decryptS3Object(keys: Buffer[], sealed: Uint8Array): Buffer {
  const b = Buffer.from(sealed);
  if (b.length < HEADER_LENGTH + TAG_LENGTH)
    throw codedError("Verschlüsseltes S3-Objekt ist unvollständig.", "S3_BESCHAEDIGT");
  const header = b.subarray(0, HEADER_LENGTH);
  const { dek, dataIv } = openHeader(keys, header);
  try {
    const decipher = createDecipheriv("aes-256-gcm", dek, dataIv, { authTagLength: TAG_LENGTH });
    decipher.setAAD(header);
    decipher.setAuthTag(b.subarray(b.length - TAG_LENGTH));
    return Buffer.concat([decipher.update(b.subarray(HEADER_LENGTH, b.length - TAG_LENGTH)), decipher.final()]);
  } catch {
    throw codedError("Verschlüsseltes S3-Objekt ist beschädigt.", "S3_BESCHAEDIGT");
  }
}

/** Entschlüsselt einen S3-Antwortstream mit konstantem Speicher und vergleicht den Klartext-Hash */
export async function verifyS3Stream(
  keys: Buffer[],
  stream: ReadableStream<Uint8Array> | null,
  expectedSha256: string,
): Promise<"ok" | "beschädigt"> {
  if (!stream) return "beschädigt";
  const headerChunks: Buffer[] = [];
  let headerBytesRead = 0;
  let decipher: DecipherGCM | null = null;
  const hash = createHash("sha256");
  let remainder = Buffer.alloc(0);

  const consume = (chunk: Buffer) => {
    if (!decipher || chunk.length === 0) return;
    const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
    if (combined.length > TAG_LENGTH) {
      hash.update(decipher.update(combined.subarray(0, combined.length - TAG_LENGTH)));
      remainder = Buffer.from(combined.subarray(combined.length - TAG_LENGTH));
    } else {
      remainder = Buffer.from(combined);
    }
  };

  for await (const raw of stream) {
    const chunk = Buffer.from(raw);
    if (!decipher) {
      const missing = HEADER_LENGTH - headerBytesRead;
      if (chunk.length < missing) {
        headerChunks.push(chunk);
        headerBytesRead += chunk.length;
        continue;
      }
      headerChunks.push(chunk.subarray(0, missing));
      const header = Buffer.concat(headerChunks);
      let opened: { dek: Buffer; dataIv: Buffer };
      try {
        opened = openHeader(keys, header);
      } catch (err) {
        if ((err as { code?: string }).code === "S3_BESCHAEDIGT") return "beschädigt";
        throw err;
      }
      decipher = createDecipheriv("aes-256-gcm", opened.dek, opened.dataIv, { authTagLength: TAG_LENGTH });
      decipher.setAAD(header);
      consume(chunk.subarray(missing));
    } else {
      consume(chunk);
    }
  }

  if (!decipher || remainder.length !== TAG_LENGTH) return "beschädigt";
  try {
    decipher.setAuthTag(remainder);
    hash.update(decipher.final());
  } catch {
    return "beschädigt";
  }
  return hash.digest("hex") === expectedSha256 ? "ok" : "beschädigt";
}
