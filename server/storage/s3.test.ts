import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { dayAfterRetentionEnd, syncObjectLocks } from "./object-locks.ts";
import { createS3Storage, type S3Config } from "./s3.ts";

/** Nachgebauter S3-Server mit Versionen und Object Lock im Modus COMPLIANCE, wie AWS ihn durchsetzt */
async function s3Server() {
  const objects = new Map<string, { id: string; bytes: Buffer; retainUntil: number }[]>();
  const requests: { method: string; path: string; headers: Record<string, string | string[] | undefined> }[] = [];
  let n = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (t: Buffer) => chunks.push(t));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://s3");
      const body = Buffer.concat(chunks);
      requests.push({ method: req.method ?? "", path: url.pathname + url.search, headers: req.headers });
      const sendError = (status: number, code: string) => {
        res.statusCode = status;
        res.end(`<Error><Code>${code}</Code><Message>geheim-123</Message></Error>`);
      };
      if (!String(req.headers.authorization).startsWith("AWS4-HMAC-SHA256 Credential=schluessel/"))
        return sendError(403, "SignatureDoesNotMatch");
      const [, bucket, ...rest] = url.pathname.split("/");
      if (bucket !== "archiv") return sendError(404, "NoSuchBucket");
      const key = rest.join("/");
      const versions = objects.get(key) ?? [];
      const current = versions.at(-1);
      if (req.method === "GET" && url.searchParams.has("versions")) {
        const prefix = url.searchParams.get("prefix") ?? "";
        const listing = [...objects]
          .filter(([k]) => k.startsWith(prefix))
          .flatMap(([k, vs]) => vs.map((v) => `<Version><Key>${k}</Key><VersionId>${v.id}</VersionId></Version>`));
        return res.end(`<ListVersionsResult>${listing.join("")}</ListVersionsResult>`);
      }
      if (req.method === "HEAD" || (req.method === "GET" && !url.search)) {
        if (!current) return sendError(404, "NoSuchKey");
        return res.end(req.method === "HEAD" ? undefined : current.bytes);
      }
      if (req.method === "PUT" && url.searchParams.has("retention")) {
        if (!current) return sendError(404, "NoSuchKey");
        if (req.headers["content-md5"] !== createHash("md5").update(body).digest("base64"))
          return sendError(400, "BadDigest");
        const until = Date.parse(/<RetainUntilDate>([^<]+)</.exec(body.toString())?.[1] ?? "");
        // Wie AWS: eine Sperre bis in die Vergangenheit lehnt der Server ab
        if (until <= Date.now()) return sendError(400, "InvalidArgument");
        if (until < current.retainUntil) return sendError(403, "AccessDenied");
        current.retainUntil = until;
        return res.end();
      }
      if (req.method === "PUT") {
        if (req.headers["content-md5"] !== createHash("md5").update(body).digest("base64"))
          return sendError(400, "BadDigest");
        if (req.headers["x-amz-checksum-sha256"] !== createHash("sha256").update(body).digest("base64"))
          return sendError(400, "BadDigest");
        const retainUntil = req.headers["x-amz-object-lock-retain-until-date"];
        versions.push({ id: `v${++n}`, bytes: body, retainUntil: retainUntil ? Date.parse(String(retainUntil)) : 0 });
        objects.set(key, versions);
        return res.end();
      }
      if (req.method === "DELETE") {
        const v = versions.find((x) => x.id === url.searchParams.get("versionId"));
        if (!v) return sendError(404, "NoSuchVersion");
        if (v.retainUntil > Date.now()) return sendError(403, "AccessDenied");
        objects.set(
          key,
          versions.filter((x) => x !== v),
        );
        return res.end();
      }
      sendError(400, "NotImplemented");
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { objects, requests, server, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const config = (endpoint: string): S3Config => ({
  endpoint,
  bucket: "archiv",
  region: "eu-central-1",
  accessKeyId: "schluessel",
  secretAccessKey: "geheim",
  pathStyle: true,
  retentionDays: 30,
});

const plainObjectKey = (sha: string) => `${sha.slice(0, 2)}/${sha}`;

describe("S3 mit Object Lock", () => {
  let s: Awaited<ReturnType<typeof s3Server>>;
  let k: S3Config;
  beforeAll(async () => {
    s = await s3Server();
    k = config(s.endpoint);
  });
  afterAll(() => new Promise<void>((ok) => s.server.close(() => ok())));

  it("lädt signiert mit Prüfsumme und Sperre hoch, liest geprüft und lädt Gleiches nicht noch einmal", async () => {
    const storage = createS3Storage(k);
    const bytes = new TextEncoder().encode("%PDF-1.7\n% Rechnung\n");
    const sha = await storage.speichern(bytes);
    const put = s.requests.find((a) => a.method === "PUT")!;
    expect(put.headers["x-amz-object-lock-mode"]).toBe("COMPLIANCE");
    expect(Date.parse(String(put.headers["x-amz-object-lock-retain-until-date"]))).toBeGreaterThan(
      Date.now() + 29 * 86_400_000,
    );
    expect(new TextDecoder().decode(await storage.laden(sha))).toBe("%PDF-1.7\n% Rechnung\n");
    await storage.speichern(bytes);
    expect(s.requests.filter((a) => a.method === "PUT")).toHaveLength(1);
    expect(storage.pfad(sha)).toBe(`s3://archiv/${plainObjectKey(sha)}`);
  });

  it("meldet eine fehlende Datei wie das Dateisystem und eine veränderte als Befund", async () => {
    const storage = createS3Storage(k);
    await expect(storage.laden("a".repeat(64))).rejects.toMatchObject({ code: "ENOENT" });
    const sha = await storage.speichern(new TextEncoder().encode("wird verändert"));
    s.objects.get(plainObjectKey(sha))!.at(-1)!.bytes = Buffer.from("anders");
    await expect(storage.laden(sha)).rejects.toThrow("Datei passt nicht zu ihrem Hash");
  });

  it("prüft Dateien gestreamt wie der Dateispeicher des Kerns: ok, fehlt, beschädigt", async () => {
    const storage = createS3Storage(k);
    const intactHash = await storage.speichern(new TextEncoder().encode("bleibt, wie es ist"));
    const changedHash = await storage.speichern(new TextEncoder().encode("wird später verändert"));
    s.objects.get(plainObjectKey(changedHash))!.at(-1)!.bytes = Buffer.from("anders");
    const missingHash = "b".repeat(64);
    expect(await storage.pruefen(intactHash)).toBe("ok");
    expect(await storage.pruefen(changedHash)).toBe("beschädigt");
    expect(await storage.pruefen(missingHash)).toBe("fehlt");
    expect(await storage.pruefenAlle([intactHash, changedHash, missingHash])).toEqual({
      dateien: 3,
      befundAnzahl: 2,
      befunde: [
        { sha256: changedHash, befund: "beschädigt" },
        { sha256: missingHash, befund: "fehlt" },
      ],
    });
    // Eine fehlende Datei, die niemand mehr braucht, ist kein Befund; gezählt wird jeder, genannt höchstens maxBefunde
    expect(
      await storage.pruefenAlle([intactHash, changedHash, missingHash], {
        nochGenutzt: async () => false,
        maxBefunde: 0,
      }),
    ).toEqual({
      dateien: 3,
      befundAnzahl: 1,
      befunde: [],
    });
  });

  it("verlängert die Sperre und löscht erst nach ihrem Ende, jede Version", async () => {
    const storage = createS3Storage({ ...k, retentionDays: 0 });
    const sha = await storage.speichern(new TextEncoder().encode("frist läuft"));
    await storage.lockUntil(sha, new Date(Date.now() + 86_400_000));
    // Der Server sagt nur Code und Status weiter, nicht seine Meldung
    await expect(storage.entfernen(sha)).rejects.toThrow(/^S3 Löschen: 403 AccessDenied$/);
    s.objects.get(plainObjectKey(sha))!.forEach((v) => {
      v.retainUntil = Date.now() - 1000;
    });
    await storage.entfernen(sha);
    expect(s.objects.get(plainObjectKey(sha))).toEqual([]);
  });

  it("rechnet das Ende der Sperre auf 0 Uhr Berlin nach dem letzten Tag der Frist", () => {
    expect(dayAfterRetentionEnd("2034-12-31").toISOString()).toBe("2034-12-31T23:00:00.000Z");
    expect(dayAfterRetentionEnd("2030-07-15").toISOString()).toBe("2030-07-15T22:00:00.000Z");
  });
});

describe("S3 mit clientseitiger Verschlüsselung", () => {
  let s: Awaited<ReturnType<typeof s3Server>>;
  const k1 = Buffer.alloc(32, 0x11);
  const k2 = Buffer.alloc(32, 0x22);

  beforeAll(async () => {
    s = await s3Server();
  });
  afterAll(() => new Promise<void>((ok) => s.server.close(() => ok())));

  it("lädt verschlüsselt mit Object Lock und Chiffretext-Prüfsumme hoch und liest/prüft gegen den Klartext-Hash", async () => {
    const storage = createS3Storage({ ...config(s.endpoint), keys: [k1] });
    const plaintext = new TextEncoder().encode("%PDF-1.7\n% Patientenakte vertraulich\n");
    const sha = await storage.speichern(plaintext);
    expect(sha).toBe(createHash("sha256").update(plaintext).digest("hex"));

    const storedBytes = s.objects.get(plainObjectKey(sha))!.at(-1)!.bytes;
    expect(storedBytes.includes(Buffer.from("Patientenakte"))).toBe(false);
    expect(storedBytes.subarray(0, 5).equals(Buffer.from([0x42, 0x4c, 0x47, 0x54, 0x01]))).toBe(true);

    const put = s.requests.findLast((a) => a.method === "PUT" && !a.path.includes("?retention"))!;
    expect(put.headers["x-amz-object-lock-mode"]).toBe("COMPLIANCE");
    expect(put.headers["x-amz-checksum-sha256"]).toBe(createHash("sha256").update(storedBytes).digest("base64"));

    expect(new TextDecoder().decode(await storage.laden(sha))).toBe("%PDF-1.7\n% Patientenakte vertraulich\n");
    expect(await storage.pruefen(sha)).toBe("ok");

    // Manipulierter Chiffretext wird beim Laden und Prüfen erkannt
    storedBytes[storedBytes.length - 1] = (storedBytes[storedBytes.length - 1] ?? 0) ^ 0x01;
    expect(await storage.pruefen(sha)).toBe("beschädigt");
    await expect(storage.laden(sha)).rejects.toThrow("beschädigt");
  });

  it("unterstützt Schlüsselrotation und meldet fehlenden Schlüssel als nicht lesbar", async () => {
    const previousStorage = createS3Storage({ ...config(s.endpoint), keys: [k1], retentionDays: 0 });
    const previousHash = await previousStorage.speichern(new TextEncoder().encode("Unter Schlüssel 1 gespeichert"));

    const rotatedStorage = createS3Storage({ ...config(s.endpoint), keys: [k2, k1], retentionDays: 0 });
    const newHash = await rotatedStorage.speichern(new TextEncoder().encode("Unter Schlüssel 2 gespeichert"));
    expect(new TextDecoder().decode(await rotatedStorage.laden(previousHash))).toBe("Unter Schlüssel 1 gespeichert");
    expect(new TextDecoder().decode(await rotatedStorage.laden(newHash))).toBe("Unter Schlüssel 2 gespeichert");
    expect(await rotatedStorage.pruefenAlle([previousHash, newHash])).toEqual({
      dateien: 2,
      befundAnzahl: 0,
      befunde: [],
    });

    const newKeyStorage = createS3Storage({ ...config(s.endpoint), keys: [k2], retentionDays: 0 });
    const result = await newKeyStorage.pruefenAlle([previousHash, newHash]);
    expect(result.befundAnzahl).toBe(1);
    expect(result.befunde[0]).toMatchObject({ sha256: previousHash, befund: "nicht lesbar" });
  });

  it("nutzt mit pathHmac stabile HMAC-Objektnamen für Speichern, Sperren, Rotation und Löschen", async () => {
    expect(() => createS3Storage({ ...config(s.endpoint), pathHmac: true })).toThrow(
      "S3_PFAD_HMAC erfordert S3_SCHLUESSEL",
    );

    const storage = createS3Storage({ ...config(s.endpoint), keys: [k1], pathHmac: true, retentionDays: 0 });
    const sha = await storage.speichern(new TextEncoder().encode("Verdeckter Objektname"));
    expect(s.objects.has(plainObjectKey(sha))).toBe(false);
    const hmacKey = storage.pfad(sha).replace("s3://archiv/", "");
    expect(hmacKey).not.toBe(plainObjectKey(sha));
    expect(s.objects.has(hmacKey)).toBe(true);

    // Sperren und Lesen über rotierten Schlüssel nutzen denselben HMAC-Pfad
    await storage.lockUntil(sha, new Date(Date.now() + 86_400_000));
    const rotatedStorage = createS3Storage({ ...config(s.endpoint), keys: [k2, k1], pathHmac: true, retentionDays: 0 });
    expect(rotatedStorage.pfad(sha)).toBe(storage.pfad(sha));
    expect(await rotatedStorage.pruefen(sha)).toBe("ok");

    // Nach Fristende vollständig entfernbar
    s.objects.get(hmacKey)!.forEach((v) => {
      v.retainUntil = Date.now() - 1000;
    });
    await rotatedStorage.entfernen(sha);
    expect(s.objects.get(hmacKey)).toEqual([]);
  });
});

describe.skipIf(!testDatenbankUrl)("Abgleich mit den Fristen gegen Postgres", () => {
  let s: Awaited<ReturnType<typeof s3Server>>;
  let k: S3Config;
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  beforeAll(async () => {
    s = await s3Server();
    k = config(s.endpoint);
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(async () => {
    await t?.aufraeumen();
    await new Promise<void>((ok) => s?.server.close(() => ok()));
  });

  it("sperrt bis zum Fristende, verlängert bei längerer Frist und nur dann", async () => {
    const storage = createS3Storage({ ...k, retentionDays: 0 });
    const bytes = new TextEncoder().encode("%PDF-1.7\n% Beleg 2026\n");
    await storage.speichern(bytes);
    const form = new FormData();
    form.append("datei", new File([bytes], "beleg.pdf"));
    const d = await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, cookie)).json();
    await t.anfrage(
      `/api/dokumente/${d.id}/einordnung`,
      json({ art: "geschaeftsbrief", entstanden: "2026-03-01" }),
      cookie,
    );

    expect(await syncObjectLocks(t.db, storage)).toEqual({ updated: 1, error: null });
    expect(s.objects.get(plainObjectKey(d.sha256))!.at(-1)!.retainUntil).toBe(Date.parse("2032-12-31T23:00:00Z"));
    expect(await syncObjectLocks(t.db, storage)).toEqual({ updated: 0, error: null });

    await t.anfrage(`/api/dokumente/${d.id}/einordnung`, json({ art: "buecher", entstanden: "2026-03-01" }), cookie);
    expect(await syncObjectLocks(t.db, storage)).toEqual({ updated: 1, error: null });
    expect(s.objects.get(plainObjectKey(d.sha256))!.at(-1)!.retainUntil).toBe(Date.parse("2036-12-31T23:00:00Z"));
    expect(await t.sql`select bis::text from objektsperren`).toEqual([{ bis: "2036-12-31" }]);
  });

  it("sperrt nichts, dessen Frist schon abgelaufen ist, und versucht es nicht jede Minute neu", async () => {
    const storage = createS3Storage({ ...k, retentionDays: 0 });
    const bytes = new TextEncoder().encode("%PDF-1.7\n% Altbestand 2010\n");
    await storage.speichern(bytes);
    const form = new FormData();
    form.append("datei", new File([bytes], "alt.pdf"));
    const d = await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, cookie)).json();
    await t.anfrage(
      `/api/dokumente/${d.id}/einordnung`,
      json({ art: "geschaeftsbrief", entstanden: "2010-03-01" }),
      cookie,
    );
    const requestCount = s.requests.length;
    expect(await syncObjectLocks(t.db, storage)).toEqual({ updated: 0, error: null });
    expect(s.requests.slice(requestCount).filter((a) => a.path.includes("?retention"))).toEqual([]);
  });

  it("gleicht Sperren auch für verschlüsselte Originale mit HMAC-Objektnamen gegen Postgres ab", async () => {
    const storage = createS3Storage({ ...k, retentionDays: 0, keys: [Buffer.alloc(32, 0x33)], pathHmac: true });
    const bytes = new TextEncoder().encode("%PDF-1.7\n% Vertraulicher Beleg 2026\n");
    await storage.speichern(bytes);
    const form = new FormData();
    form.append("datei", new File([bytes], "vertraulich.pdf"));
    const d = await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, cookie)).json();
    await t.anfrage(
      `/api/dokumente/${d.id}/einordnung`,
      json({ art: "geschaeftsbrief", entstanden: "2026-04-01" }),
      cookie,
    );
    expect(await syncObjectLocks(t.db, storage)).toEqual({ updated: 1, error: null });
    const hmacKey = storage.pfad(d.sha256).replace("s3://archiv/", "");
    expect(s.objects.get(hmacKey)!.at(-1)!.retainUntil).toBe(Date.parse("2032-12-31T23:00:00Z"));
  });
});
