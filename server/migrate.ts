import { prepareDatabase } from "./db/migrations.ts";
import { databaseAccessWarning } from "./db/permissions.ts";
import { readEnv } from "./env.ts";

/*
 * Migrationsschritt vor dem Server (server/start.sh): wendet die Migrationen mit MIGRATION_DATABASE_URL an und vergibt
 * der App-Anmeldung aus DATABASE_URL ihre Rechte. Ohne MIGRATION_DATABASE_URL wie der Server selbst (bisheriger Betrieb
 * mit einer Anmeldung). Die Adressen kommen nie ins Log.
 */
const env = readEnv();
if (!env.DATABASE_URL) throw new Error("DATABASE_URL fehlt");
const access = await prepareDatabase({ appUrl: env.DATABASE_URL, migrationUrl: env.MIGRATION_DATABASE_URL });
const warning = databaseAccessWarning(access);
if (warning) console.warn(warning);
console.log(
  `Migrationen angewendet; App-Anmeldung ${access.anmeldung}${access.eingeschraenkt ? " ist eingeschränkt" : ""}`,
);
