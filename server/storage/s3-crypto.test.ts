import { randomBytes } from "node:crypto";
import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { describe, expect, it } from "vitest";
import { readEnv } from "../env.ts";
import { storageFromEnv } from "./configuration.ts";
import { decryptS3Object, encryptS3Object, parseS3Keys, s3PathHash, verifyS3Stream } from "./s3-crypto.ts";

const streamAus = (bytes: Uint8Array, stueckGroesse: number) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += stueckGroesse) c.enqueue(bytes.subarray(i, i + stueckGroesse));
      c.close();
    },
  });

describe("S3-Verschlüsselung (Envelope Encryption)", () => {
  const k1 = randomBytes(32);
  const k2 = randomBytes(32);

  it("liest einen oder mehrere 32-Byte-Schlüssel aus base64 und lehnt ungültige ab", () => {
    const single = parseS3Keys(k1.toString("base64"));
    expect(single).toHaveLength(1);
    expect(single[0]!.equals(k1)).toBe(true);

    const pair = parseS3Keys(` ${k2.toString("base64")} , ${k1.toString("base64")} `);
    expect(pair).toHaveLength(2);
    expect(pair[0]!.equals(k2)).toBe(true);
    expect(pair[1]!.equals(k1)).toBe(true);

    expect(() => parseS3Keys("")).toThrow("S3_SCHLUESSEL");
    expect(() => parseS3Keys(randomBytes(16).toString("base64"))).toThrow("32 Bytes");
  });

  it("lehnt ungültiges base64 und falsch getrennte Schlüssel bei Rotation ab", () => {
    const b1 = k1.toString("base64");
    const b2 = k2.toString("base64");
    expect(() => parseS3Keys(`${b2} ${b1}`)).toThrow("32 Bytes");
    expect(() => parseS3Keys(`${b2};${b1}`)).toThrow("32 Bytes");
    expect(() => parseS3Keys(`${b2}${b1}`)).toThrow("32 Bytes");
    expect(() => parseS3Keys(`${b1.slice(0, 10)}!${b1.slice(10)}`)).toThrow("32 Bytes");
    expect(() => parseS3Keys(`${b1}extra`)).toThrow("32 Bytes");
  });

  it("verschlüsselt und entschlüsselt mit eigenem Datenschlüssel je Aufruf, auch leer", () => {
    for (const plaintext of [Buffer.alloc(0), Buffer.from("Geheimer Arztbrief § 203 StGB"), randomBytes(200_000)]) {
      const a = encryptS3Object(k1, plaintext);
      const b = encryptS3Object(k1, plaintext);
      expect(a.equals(b)).toBe(false);
      if (plaintext.length > 0) expect(a.includes(plaintext)).toBe(false);
      expect(decryptS3Object([k1], a).equals(plaintext)).toBe(true);
    }
  });

  it("unterstützt Schlüsselrotation beim Entschlüsseln und meldet fehlenden Schlüssel klar", () => {
    const plaintext = Buffer.from("Altbestand unter Schlüssel 1");
    const sealed = encryptS3Object(k1, plaintext);
    expect(decryptS3Object([k2, k1], sealed).equals(plaintext)).toBe(true);
    expect(() => decryptS3Object([k2], sealed)).toThrow("Kein passender S3_SCHLUESSEL");
  });

  it("erkennt Änderungen an Kopf, Datenschlüssel, Chiffretext und Tag", () => {
    const sealed = encryptS3Object(k1, Buffer.from("Unveränderbar"));
    for (const pos of [0, 6, 15, 45, 90, sealed.length - 1]) {
      const damaged = Buffer.from(sealed);
      damaged[pos] = (damaged[pos] ?? 0) ^ 0x01;
      expect(() => decryptS3Object([k1], damaged)).toThrow();
    }
    expect(() => decryptS3Object([k1], sealed.subarray(0, 40))).toThrow("unvollständig");
  });

  it("prüft gestreamt über beliebige Stückgrößen (auch 1 Byte und 7 Bytes)", async () => {
    const plaintext = Buffer.from("Streaming-Prüfung über Kopf- und Tag-Grenzen hinweg");
    const sha = sha256Of(plaintext);
    const sealed = encryptS3Object(k1, plaintext);

    for (const groesse of [1, 7, 16, 85, 1024]) {
      expect(await verifyS3Stream([k2, k1], streamAus(sealed, groesse), sha)).toBe("ok");
    }
    // Leerer Klartext (exakt 85 + 16 = 101 Bytes)
    const leer = encryptS3Object(k1, Buffer.alloc(0));
    expect(leer).toHaveLength(101);
    expect(await verifyS3Stream([k1], streamAus(leer, 17), sha256Of(Buffer.alloc(0)))).toBe("ok");
    // Falscher erwarteter Klartext-Hash (z. B. vertauschte Objekte)
    expect(await verifyS3Stream([k1], streamAus(sealed, 13), "0".repeat(64))).toBe("beschädigt");
    // Manipulierter Tag
    const damaged = Buffer.from(sealed);
    damaged[damaged.length - 1] = (damaged[damaged.length - 1] ?? 0) ^ 0xff;
    expect(await verifyS3Stream([k1], streamAus(damaged, 13), sha)).toBe("beschädigt");
    // Unbekannter Schlüssel wirft, statt als beschädigte Datei zu gelten
    await expect(verifyS3Stream([k2], streamAus(sealed, 13), sha)).rejects.toThrow("Kein passender S3_SCHLUESSEL");
  });

  it("hält den HMAC-Pfad stabil, wenn ein neuer Schlüssel vorangestellt wird", () => {
    const sha = sha256Of(Buffer.from("Dokument"));
    const pfadAlt = s3PathHash([k1], sha);
    expect(pfadAlt).toMatch(/^[0-9a-f]{64}$/);
    expect(pfadAlt).not.toBe(sha);
    expect(s3PathHash([k2, k1], sha)).toBe(pfadAlt);
  });

  it("reicht S3_SCHLUESSEL und S3_PFAD_HMAC über readEnv und storageFromEnv durch", () => {
    const config = {
      S3_ENDPUNKT: "https://s3.example.org",
      S3_BUCKET: "archiv",
      S3_ZUGANG_ID: "id",
      S3_ZUGANG_GEHEIMNIS: "geheim",
    };
    const sha = sha256Of(Buffer.from("Umgebungstest"));
    const { storage } = storageFromEnv(
      readEnv({ ...config, S3_SCHLUESSEL: k1.toString("base64"), S3_PFAD_HMAC: "true" }),
    );
    const erwartet = s3PathHash([k1], sha);
    expect(storage.pfad(sha)).toBe(`s3://archiv/${erwartet.slice(0, 2)}/${erwartet}`);
    expect(() => storageFromEnv(readEnv({ ...config, S3_PFAD_HMAC: "true" }))).toThrow(
      "S3_PFAD_HMAC erfordert S3_SCHLUESSEL",
    );
  });
});
