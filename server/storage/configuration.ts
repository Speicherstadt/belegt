import { type Dateispeicher, dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import type { Env } from "../env.ts";
import { createS3Storage, type LockableStorage } from "./s3.ts";
import { parseS3Keys } from "./s3-crypto.ts";

/** Der Speicher aus der Umgebung: S3 mit Object Lock, wenn S3_ENDPUNKT gesetzt ist, sonst DOCUMENTS_DIR */
export function storageFromEnv(env: Env): { storage: Dateispeicher; lockableStorage: LockableStorage | null } {
  if (!env.S3_ENDPUNKT)
    return { storage: dateispeicher({ verzeichnis: () => env.DOCUMENTS_DIR }), lockableStorage: null };
  if (!env.S3_BUCKET || !env.S3_ZUGANG_ID || !env.S3_ZUGANG_GEHEIMNIS)
    throw new Error("Mit S3_ENDPUNKT braucht es S3_BUCKET, S3_ZUGANG_ID und S3_ZUGANG_GEHEIMNIS");
  const keys = env.S3_SCHLUESSEL ? parseS3Keys(env.S3_SCHLUESSEL) : undefined;
  const s3 = createS3Storage({
    endpoint: env.S3_ENDPUNKT,
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    accessKeyId: env.S3_ZUGANG_ID,
    secretAccessKey: env.S3_ZUGANG_GEHEIMNIS,
    pathStyle: env.S3_PFAD_STIL,
    retentionDays: env.S3_SPERRE_TAGE,
    keys,
    pathHmac: env.S3_PFAD_HMAC,
  });
  return { storage: s3, lockableStorage: s3 };
}
