import { connectDatabase } from "./db/client.ts";
import { assertNotNewer } from "./db/migrations.ts";
import { databaseAccessWarning, readDatabaseAccess } from "./db/permissions.ts";
import { readEnv } from "./env.ts";
import { listenHost, smtpOptions, smtpServer } from "./mail/smtp.ts";
import { protectProcessMemory } from "./process-memory.ts";
import { onShutdown } from "./shutdown.ts";
import { speicherAusEnv } from "./speicher/auswahl.ts";

/*
 * SMTP-Journal als eigener Prozess: nimmt Mails per SMTP an und archiviert sie (server/mail/smtp.ts). Migrationen
 * wendet der Server an.
 */
protectProcessMemory();
const env = readEnv();
if (!env.DATABASE_URL) throw new Error("DATABASE_URL fehlt");
const { db, sql } = connectDatabase(env.DATABASE_URL);
await assertNotNewer(sql);
// Mehr Rechte als nötig: Warnung im Log, Betrieb wie bisher (docs/absicherung.md, „Getrennte Datenbankrollen“)
const warning = databaseAccessWarning(await readDatabaseAccess(sql));
if (warning) console.warn(`SMTP-Journal: ${warning}`);
const { speicher: storage } = speicherAusEnv(env);
const options = smtpOptions(env);
const server = smtpServer({ db, speicher: storage }, options);
server.on("error", async (err) => {
  console.error(`SMTP-Journal: ${err.message}`);
  // Hier kommen auch Fehler einzelner Verbindungen an (TLS, Abbruch); nur wer gar nicht erst lauscht, endet, damit der
  // Container neu startet
  if (server.server.listening) return;
  console.error("SMTP-Journal: nicht gestartet, der Prozess endet");
  await sql.end({ timeout: 5 }).finally(() => process.exit(1));
});
server.listen(env.SMTP_PORT, listenHost(), () =>
  console.log(`SMTP-Journal auf Port ${env.SMTP_PORT}${options.tls ? " mit STARTTLS" : " ohne TLS"}`),
);

// Wer gerade eine Mail schickt, bekommt noch seine Quittung; nach closeTimeout (server/mail/smtp.ts) endet jede Verbindung
onShutdown(() => new Promise<void>((done) => server.close(done)), 8_000);
