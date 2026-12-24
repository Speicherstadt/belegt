import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/*
 * AES-256-GCM für Geheimnisse in der Datenbank (Spalte ciphertext), wie in Haben (apps/web/src/server/crypto.ts):
 * Ergebnis IV | Tag | Chiffrat. Der Schlüssel kommt aus BELEGT_SCHLUESSEL (32 Bytes, base64) und nie in die Datenbank.
 */
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export function parseEncryptionKey(base64: string): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32)
    throw new Error("BELEGT_SCHLUESSEL muss 32 Bytes lang sein (base64), etwa aus openssl rand -base64 32");
  return key;
}

export function encrypt(key: Buffer, plaintext: Uint8Array): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decrypt(key: Buffer, sealed: Uint8Array): Buffer {
  const b = Buffer.from(sealed);
  // Ein gekürzter Tag ließe sich mit wenigen Versuchen fälschen
  if (b.length < IV_LENGTH + TAG_LENGTH) throw new Error("Verschlüsselter Wert ist unvollständig.");
  const decipher = createDecipheriv("aes-256-gcm", key, b.subarray(0, IV_LENGTH), { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(b.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
  return Buffer.concat([decipher.update(b.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]);
}
