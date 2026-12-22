import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTimestampRequest, readTimestampResponse, requestTimestamp } from "./rfc3161.ts";
import { hasOpenSsl, testTsa } from "./tsa-test.ts";

describe.skipIf(!hasOpenSsl)("Zeitstempel nach RFC 3161 (gegen OpenSSL als Dienst)", () => {
  let tsa: Awaited<ReturnType<typeof testTsa>>;
  beforeAll(async () => {
    tsa = await testTsa();
  });
  afterAll(() => tsa?.close());

  it("holt ein Token, das zum Hash passt und das openssl unabhängig bestätigt", async () => {
    const hash = createHash("sha256").update("Kopf der Kette").digest();
    const z = await requestTimestamp(tsa.url, hash);
    expect(Math.abs(z.time.getTime() - Date.now())).toBeLessThan(60_000);
    expect(z.serialNumber).toMatch(/^[0-9a-f]+$/);
    expect(tsa.verify(z.token, hash.toString("hex"))).toBe(true);
    expect(tsa.verify(z.token, createHash("sha256").update("etwas anderes").digest("hex"))).toBe(false);
  });

  it("lehnt eine Antwort für einen anderen Hash oder eine andere Nonce ab", async () => {
    const hash = randomBytes(32);
    const nonce = randomBytes(8);
    const res = await fetch(tsa.url, { method: "POST", body: new Uint8Array(createTimestampRequest(hash, nonce)) });
    const response = new Uint8Array(await res.arrayBuffer());
    expect(readTimestampResponse(response, hash, nonce).token.length).toBeGreaterThan(100);
    expect(() => readTimestampResponse(response, randomBytes(32), nonce)).toThrow("gilt nicht für diesen Hash");
    expect(() => readTimestampResponse(response, hash, randomBytes(8))).toThrow("Nonce passt nicht");
    expect(() => readTimestampResponse(response.subarray(0, 40), hash, nonce)).toThrow();
  });

  it("lehnt eine Zeit ab, die es nicht gibt (Monat 13), statt ein ungültiges Datum zu liefern", async () => {
    const hash = randomBytes(32);
    const nonce = randomBytes(8);
    const res = await fetch(tsa.url, { method: "POST", body: new Uint8Array(createTimestampRequest(hash, nonce)) });
    const response = Buffer.from(await res.arrayBuffer());
    // GeneralizedTime: Tag 0x18, Länge, dann JJJJMMTT…; der Monat steht an den Stellen 4 und 5
    const time = response.findIndex((b, i) => b === 0x18 && /^\d{14}/.test(response.toString("ascii", i + 2, i + 16)));
    response.write("13", time + 2 + 4, "ascii");
    expect(() => readTimestampResponse(new Uint8Array(response), hash, nonce)).toThrow("Zeit nicht lesbar");
  });

  it("meldet einen Fehler des Dienstes", async () => {
    tsa.state.rejectRequests = true;
    await expect(requestTimestamp(tsa.url, randomBytes(32))).rejects.toThrow("Zeitstempel: Antwort 503");
    tsa.state.rejectRequests = false;
  });
});
