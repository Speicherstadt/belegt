import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, parseEncryptionKey } from "./crypto.ts";

const key = randomBytes(32);

describe("Verschlüsselung", () => {
  it("entschlüsselt, was sie verschlüsselt hat, mit neuem IV bei jedem Aufruf", () => {
    const a = encrypt(key, Buffer.from("geheim"));
    const b = encrypt(key, Buffer.from("geheim"));
    expect(a.equals(b)).toBe(false);
    expect(decrypt(key, a).toString()).toBe("geheim");
    expect(a.includes(Buffer.from("geheim"))).toBe(false);
  });

  it("lehnt veränderte, gekürzte und mit anderem Schlüssel verschlüsselte Werte ab", () => {
    const v = encrypt(key, Buffer.from("geheim"));
    const tampered = Buffer.from(v);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => decrypt(key, tampered)).toThrow();
    expect(() => decrypt(key, v.subarray(0, 20))).toThrow(/unvollständig/);
    expect(() => decrypt(randomBytes(32), v)).toThrow();
  });

  it("verlangt einen Schlüssel von 32 Bytes", () => {
    expect(() => parseEncryptionKey(Buffer.alloc(16).toString("base64"))).toThrow(/32 Bytes/);
    expect(parseEncryptionKey(Buffer.alloc(32).toString("base64"))).toHaveLength(32);
  });
});
