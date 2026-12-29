import { existsSync } from "node:fs";
import { createSetupCode } from "@speicherstadt/auth-security/setup-code";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { parseEncryptionKey } from "./crypto.ts";
import { connectDatabase } from "./db/client.ts";
import { prepareDatabase } from "./db/migrations.ts";
import { databaseAccessWarning } from "./db/permissions.ts";
import { isSetupComplete } from "./db/status.ts";
import { readEnv } from "./env.ts";
import { createClientIpResolver, parseTrustedProxies } from "./http/client-ip.ts";
import { openImapMailbox } from "./mail/imapflow.ts";
import { oauthConfigFromEnv } from "./mail/oauth.ts";
import { releaseHeldLocks } from "./mail/poll-lease.ts";
import { notificationMailFromEnv } from "./notifications/smtp.ts";
import { protectProcessMemory } from "./process-memory.ts";
import { onShutdown } from "./shutdown.ts";
import { storageFromEnv } from "./storage/configuration.ts";

protectProcessMemory();
const env = readEnv();
if (!env.DATABASE_URL) throw new Error("DATABASE_URL fehlt");
if (!env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET fehlt (mindestens 32 Zeichen)");

// Getrennte Rollen: migriert mit MIGRATION_DATABASE_URL, sonst wie bisher mit DATABASE_URL (dann mit Warnung)
const access = await prepareDatabase({ appUrl: env.DATABASE_URL, migrationUrl: env.MIGRATION_DATABASE_URL });
const warning = databaseAccessWarning(access);
if (warning) console.warn(warning);
const { db } = connectDatabase(env.DATABASE_URL);
const { storage, lockableStorage } = storageFromEnv(env);
// Einrichtungscode für das erste Konto: bei jedem Start neu, nur im Log
const setupCode = createSetupCode();
if (!(await isSetupComplete(db))) console.log(`Belegt ist noch nicht eingerichtet. Einrichtungscode: ${setupCode}`);
const oidc =
  env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET
    ? {
        issuer: env.OIDC_ISSUER,
        clientId: env.OIDC_CLIENT_ID,
        clientSecret: env.OIDC_CLIENT_SECRET,
        name: env.OIDC_NAME,
      }
    : undefined;
const auth = createAuth({
  db,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  setupCode: setupCode,
  oidc,
});
const encryptionKey = env.BELEGT_SCHLUESSEL ? parseEncryptionKey(env.BELEGT_SCHLUESSEL) : undefined;
// Die gebaute Oberfläche liefert der Server selbst aus, wenn es sie gibt (bun run build); sonst Vite in der Entwicklung
const frontendDirectory = existsSync("dist/index.html") ? "dist" : undefined;
// Adresse der Verbindung je Anfrage für Better Auth; X-Forwarded-For nur von BELEGT_TRUSTED_PROXIES
const clientAddresses = new WeakMap<Request, string | undefined>();
const resolveClientIp = createClientIpResolver(parseTrustedProxies(env.BELEGT_TRUSTED_PROXIES));
const app = createApp({
  clientIp: (req) => resolveClientIp(req.headers, clientAddresses.get(req)),
  db,
  speicher: storage,
  auth,
  encryptionKey: encryptionKey,
  openMailbox: openImapMailbox,
  pollIntervalMinutes: env.ABRUF_MINUTEN,
  oauth: oauthConfigFromEnv(env),
  oidcName: oidc?.name,
  embedOrigin: env.BELEGT_EMBED_ORIGIN,
  objectLock: !!lockableStorage,
  s3Encrypted: !!(lockableStorage && env.S3_SCHLUESSEL),
  inboxFolder: !!env.EINGANG_ORDNER,
  storageDirectory: env.S3_ENDPUNKT ? undefined : env.DOCUMENTS_DIR,
  invoiceValidation: !!env.VALIDATOR_URL,
  separatorSheetCode: env.TRENNBLATT_CODE,
  aiModel: env.KI_URL && env.KI_MODELL ? { model: env.KI_MODELL, host: new URL(env.KI_URL).host } : undefined,
  openWith:
    env.OEFFNEN_MIT_NAME && env.OEFFNEN_MIT_URL ? { name: env.OEFFNEN_MIT_NAME, url: env.OEFFNEN_MIT_URL } : undefined,
  importDirectory: env.IMPORT_ORDNER,
  importMaxBytes: env.IMPORT_MAX_GB * 1024 ** 3,
  mail: notificationMailFromEnv(env),
  frontendDirectory: frontendDirectory,
  longRequest: (req, idleSeconds) => server.timeout(req, idleSeconds),
});

// Große Anfragen nur für den Export aus Paperless-ngx; alle anderen begrenzt die App selbst (server/app.ts)
const server = Bun.serve({
  port: env.PORT,
  fetch: (req, server) => {
    clientAddresses.set(req, server.requestIP(req)?.address);
    return app.fetch(req);
  },
  maxRequestBodySize: Math.max(110 * 1024 * 1024, env.IMPORT_MAX_GB * 1024 ** 3 + 1024 * 1024),
});
console.log(`Belegt läuft auf Port ${env.PORT}`);

// Ein laufender Abruf gibt sein Postfach frei, sonst wartet der nächste Prozess auf die Frist der Sperre
onShutdown(() => releaseHeldLocks(db));
