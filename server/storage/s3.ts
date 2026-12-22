import { createHash } from "node:crypto";
import type { Dateispeicher, PruefenAlleErgebnis } from "@speicherstadt/gobd-kern/dateispeicher";
import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { AwsClient } from "aws4fetch";
import { XMLParser } from "fast-xml-parser";
import { decryptS3Object, encryptS3Object, s3PathHash, verifyS3Stream } from "./s3-crypto.ts";

/**
 * Dateien in einem S3-Bucket mit Object Lock (AWS S3, Ceph, Garage, MinIO …): Schlüssel wie im Dateisystem
 * (ab/abcdef… oder mit pfadHmac als HMAC-SHA256), Prüfsumme SHA-256 beim Hochladen, die Datei beim Lesen gegen ihren
 * Klartext-Hash geprüft. Optional verschlüsselt Belegt jedes Original vor dem Hochladen clientseitig (s3-crypto.ts).
 * Eine Sperre im Modus COMPLIANCE kann niemand verkürzen oder aufheben, auch nicht mit dem Schlüssel des Kontos;
 * Belegt verlängert sie bis zum Fristende (object-locks.ts). Der Bucket muss mit Object Lock angelegt sein.
 */

export interface S3Config {
  /** Basis-Adresse, etwa https://s3.eu-central-1.amazonaws.com oder http://garage:3900 */
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Bucket im Pfad (http://host/bucket/key) statt als Subdomain; die meisten selbst betriebenen Server wollen das */
  pathStyle: boolean;
  /** Sperre ab dem Hochladen in Tagen, bevor ein Dokument eingeordnet ist; 0: erst mit der Einordnung */
  retentionDays: number;
  /** Optional: 32-Byte-Hauptschlüssel für clientseitige Verschlüsselung (erster schreibt, alle lesen) */
  keys?: Buffer[];
  /** Optional: Objektnamen als HMAC-SHA256 statt Klartext-Hash (erfordert keys) */
  pathHmac?: boolean;
}

export interface LockableStorage extends Dateispeicher {
  /** Verlängert die Sperre der Datei bis zu diesem Zeitpunkt (verkürzen geht im Modus COMPLIANCE nicht) */
  lockUntil(sha256: string, until: Date): Promise<void>;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const xml = new XMLParser({ removeNSPrefix: true, parseTagValue: false, processEntities: false });

const md5 = (b: Uint8Array | string) => createHash("md5").update(b).digest("base64");

/** Fehler wie vom Dateisystem, damit die Prüfung „Datei fehlt“ meldet (dateienPruefen) */
const missingFile = () => Object.assign(new Error("Datei fehlt"), { code: "ENOENT" });

function objectKey(k: S3Config, sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Ungültiger Hash");
  const name = k.pathHmac && k.keys ? s3PathHash(k.keys, sha256) : sha256;
  return `${name.slice(0, 2)}/${name}`;
}

function prepareUpload(k: S3Config, bytes: Uint8Array, sha256: string) {
  const activeKey = k.keys?.[0];
  const payload = activeKey ? encryptS3Object(activeKey, bytes) : bytes;
  const checksum = activeKey ? sha256Of(payload) : sha256;
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream",
    // Der Server prüft den Inhalt selbst; Object Lock verlangt eine Prüfsumme
    "content-md5": md5(payload),
    "x-amz-sdk-checksum-algorithm": "SHA256",
    "x-amz-checksum-sha256": Buffer.from(checksum, "hex").toString("base64"),
  };
  if (k.retentionDays > 0) {
    headers["x-amz-object-lock-mode"] = "COMPLIANCE";
    headers["x-amz-object-lock-retain-until-date"] = new Date(Date.now() + k.retentionDays * 86_400_000).toISOString();
  }
  return { headers, body: new Uint8Array(payload) };
}

export function createS3Storage(k: S3Config, fetchRequest: Fetch = fetch): LockableStorage {
  if (k.pathHmac && !k.keys?.length) throw new Error("S3_PFAD_HMAC erfordert S3_SCHLUESSEL");
  const aws = new AwsClient({
    accessKeyId: k.accessKeyId,
    secretAccessKey: k.secretAccessKey,
    region: k.region,
    service: "s3",
  });
  const endpoint = new URL(k.endpoint);
  const keyForHash = (sha256: string) => objectKey(k, sha256);
  const objectUrl = (key: string, query = "") => {
    const u = k.pathStyle
      ? new URL(`/${k.bucket}/${key}`, endpoint)
      : new URL(`/${key}`, `${endpoint.protocol}//${k.bucket}.${endpoint.host}`);
    return `${u.toString()}${query}`;
  };
  async function send(url: string, init: RequestInit = {}) {
    const signed = await aws.sign(url, init);
    return fetchRequest(signed.url, {
      method: signed.method,
      headers: signed.headers,
      ...(init.body ? { body: init.body } : {}),
    });
  }
  const checkResponse = async (res: Response, operation: string) => {
    if (res.ok) return res;
    // Nur Code und Status, nicht der ganze Text: der kann Kennungen des Kontos enthalten
    const code = /<Code>([^<]+)<\/Code>/.exec(await res.text().catch(() => ""))?.[1];
    throw new Error(`S3 ${operation}: ${res.status}${code ? ` ${code}` : ""}`);
  };

  /** Liest die Datei gestreamt (bei Verschlüsselung entschlüsselt) und vergleicht ihren Klartext-Hash */
  async function verifyFile(sha256: string): Promise<"ok" | "fehlt" | "beschädigt"> {
    const res = await send(objectUrl(keyForHash(sha256)));
    if (res.status === 404) {
      await res.body?.cancel();
      return "fehlt";
    }
    await checkResponse(res, "Lesen");
    if (k.keys?.length) return verifyS3Stream(k.keys, res.body, sha256);
    const hash = createHash("sha256");
    if (res.body) for await (const chunk of res.body) hash.update(chunk);
    return hash.digest("hex") === sha256 ? "ok" : "beschädigt";
  }

  return {
    pfad: (sha256) => `s3://${k.bucket}/${keyForHash(sha256)}`,

    pruefen: verifyFile,

    // Wie der Dateispeicher des Kerns: nacheinander, eine Datei, die sich nicht lesen lässt, ist ein Befund
    async pruefenAlle(hashes, { nochGenutzt, maxBefunde = Number.POSITIVE_INFINITY } = {}) {
      const result: PruefenAlleErgebnis = { dateien: 0, befundAnzahl: 0, befunde: [] };
      for (const sha256 of hashes) {
        result.dateien++;
        const finding = await verifyFile(sha256).then(
          (b) => (b === "ok" ? null : { befund: b }),
          (error: unknown) => ({ befund: "nicht lesbar" as const, ursache: String(error) }),
        );
        if (!finding || (finding.befund === "fehlt" && nochGenutzt && !(await nochGenutzt(sha256)))) continue;
        result.befundAnzahl++;
        if (result.befunde.length < maxBefunde) result.befunde.push({ sha256, ...finding });
      }
      return result;
    },

    async speichern(bytes) {
      const sha256 = sha256Of(bytes);
      const key = keyForHash(sha256);
      if ((await send(objectUrl(key), { method: "HEAD" })).ok) return sha256;
      const { headers, body } = prepareUpload(k, bytes, sha256);
      await checkResponse(await send(objectUrl(key), { method: "PUT", headers: headers, body }), "Hochladen");
      return sha256;
    },

    async laden(sha256) {
      const res = await send(objectUrl(keyForHash(sha256)));
      if (res.status === 404) throw missingFile();
      await checkResponse(res, "Lesen");
      const raw = Buffer.from(await res.arrayBuffer());
      const bytes = k.keys?.length ? decryptS3Object(k.keys, raw) : raw;
      if (sha256Of(bytes) !== sha256) throw new Error("Datei passt nicht zu ihrem Hash");
      return bytes;
    },

    async entfernen(sha256) {
      const key = keyForHash(sha256);
      // Mit Object Lock ist der Bucket versioniert: erst das Löschen jeder Version entfernt die Datei wirklich
      const listing = await checkResponse(
        await send(objectUrl("", `?versions&prefix=${encodeURIComponent(key)}`).replace(/\/\?/, "?")),
        "Versionen",
      );
      const response = xml.parse(await listing.text()) as {
        ListVersionsResult?: { Version?: unknown; DeleteMarker?: unknown };
      };
      const versions = [response.ListVersionsResult?.Version, response.ListVersionsResult?.DeleteMarker]
        .flatMap((v) => (Array.isArray(v) ? v : v ? [v] : []))
        .filter((v): v is { Key: string; VersionId: string } => (v as { Key?: string }).Key === key);
      for (const v of versions)
        await checkResponse(
          await send(objectUrl(key, `?versionId=${encodeURIComponent(v.VersionId)}`), { method: "DELETE" }),
          "Löschen",
        );
    },

    async lockUntil(sha256, until) {
      const body = `<Retention xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Mode>COMPLIANCE</Mode><RetainUntilDate>${until.toISOString()}</RetainUntilDate></Retention>`;
      await checkResponse(
        await send(objectUrl(keyForHash(sha256), "?retention"), {
          method: "PUT",
          headers: { "content-type": "application/xml", "content-md5": md5(body) },
          body,
        }),
        "Sperre",
      );
    },
  };
}
