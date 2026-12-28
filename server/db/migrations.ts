import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { type DatabaseAccess, grantAppPermissions, readDatabaseAccess, validateAppLogin } from "./permissions.ts";

/** Ordner mit den Migrationen von drizzle-kit */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Zwei gleichzeitig startende Server migrieren nacheinander statt gegeneinander („belegt“ als Zahl) */
const MIGRATION_LOCK = 0x62656c656774;

const journal = (folder: string) => join(folder, "meta", "_journal.json");

const readJournal = (folder: string): { when: number }[] => JSON.parse(readFileSync(journal(folder), "utf8")).entries;

/** Zeitpunkt der neuesten Migration im Journal und in der Datenbank (null: keine); drizzle speichert when als created_at */
async function newestMigrations(sql: postgres.Sql, folder: string) {
  const [z] = await sql<{ letzte: string | null }[]>`
    select max(created_at)::text as letzte from drizzle.__drizzle_migrations`.catch(() => [{ letzte: null }]);
  return { code: Math.max(...readJournal(folder).map((e) => e.when)), database: z?.letzte ? Number(z.letzte) : null };
}

/**
 * Eine ältere Version auf einer Datenbank, die eine neuere schon umgestellt hat, startet nicht: Ihr fehlen neue Regeln.
 * Worker und SMTP-Journal fragen selbst, denn sie können ohne den Server starten.
 */
export async function assertNotNewer(sql: postgres.Sql, folder = MIGRATIONS_DIR): Promise<void> {
  if (!existsSync(journal(folder))) return;
  const { code, database } = await newestMigrations(sql, folder);
  if (database !== null && database > code)
    throw new Error(
      "Die Datenbank gehört zu einer neueren Version von Belegt. Die neuere Version starten oder die Sicherung von vor dem Update einspielen (docs/update.md, „Zurück auf die vorige Version“).",
    );
}

/** Wendet alle Migrationen an; ohne Migrationen (Journal von drizzle-kit fehlt) geschieht nichts */
export async function runMigrations(url: string, folder = MIGRATIONS_DIR): Promise<void> {
  if (!existsSync(journal(folder))) return;
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK})`;
    await assertNotNewer(sql, folder);
    await migrate(drizzle(sql), { migrationsFolder: folder });
  } finally {
    await sql.end();
  }
}

/**
 * Getrennte Rollen: migriert mit der Eigentümerverbindung und vergibt danach der App-Anmeldung genau ihre Rechte, auch
 * wenn keine Migration neu war. Beide Anmeldungen werden vor der ersten Änderung geprüft; stimmt etwas nicht, bricht
 * der Start ab, statt mit dem Eigentümer weiterzulaufen.
 */
export async function migrateAndGrantPermissions(
  migrationUrl: string,
  appUrl: string,
  folder = MIGRATIONS_DIR,
): Promise<DatabaseAccess> {
  const owner = postgres(migrationUrl, { max: 1, onnotice: () => {} });
  const app = postgres(appUrl, { max: 1, onnotice: () => {} });
  try {
    await owner`select pg_advisory_lock(${MIGRATION_LOCK})`;
    const appIdentity = await validateAppLogin(owner, app, MIGRATION_LOCK);
    if (existsSync(journal(folder))) {
      await assertNotNewer(owner, folder);
      await migrate(drizzle(owner), { migrationsFolder: folder });
    }
    return await grantAppPermissions(owner, appIdentity);
  } finally {
    await Promise.all([owner.end(), app.end()]);
  }
}

/** Ob die neueste Migration aus dem Journal angewendet ist */
export async function migrationsAreCurrent(sql: postgres.Sql, folder = MIGRATIONS_DIR): Promise<boolean> {
  if (!existsSync(journal(folder))) return true;
  const { code, database } = await newestMigrations(sql, folder);
  return database !== null && database >= code;
}

/**
 * Was der Server vor dem Start mit der Datenbank tut:
 * - mit MIGRATION_DATABASE_URL: migrieren und Rechte vergeben (getrennte Rollen);
 * - ohne, mit einer Anmeldung ohne Eigentum und Adminrechte: Das Startskript hat schon migriert (server/start.sh); fehlt eine
 *   Migration, startet der Server nicht;
 * - ohne und mit Eigentümer-Anmeldung (bestehende Installationen): migrieren wie bisher, mit Warnung im Log.
 * Gibt die Warnung für Log und Oberfläche zurück.
 */
export async function prepareDatabase(
  { appUrl, migrationUrl }: { appUrl: string; migrationUrl?: string },
  folder = MIGRATIONS_DIR,
): Promise<DatabaseAccess> {
  if (migrationUrl) return migrateAndGrantPermissions(migrationUrl, appUrl, folder);
  const sql = postgres(appUrl, { max: 1, onnotice: () => {} });
  try {
    const access = await readDatabaseAccess(sql);
    // Migrieren kann nur eine Anmeldung mit Eigentum oder Adminrechten; jede andere ist eine App-Anmeldung, auch mit Befunden
    if (!access.probleme.some((p) => p === "admin" || p === "eigentuemer")) {
      if (!(await migrationsAreCurrent(sql, folder)))
        throw new Error(
          "Migrationen fehlen und die App-Anmeldung darf sie nicht anwenden: MIGRATION_DATABASE_URL setzen (Eigentümer der Datenbank).",
        );
      await assertNotNewer(sql, folder);
      return access;
    }
  } finally {
    await sql.end();
  }
  await runMigrations(appUrl, folder);
  const sql2 = postgres(appUrl, { max: 1, onnotice: () => {} });
  try {
    return await readDatabaseAccess(sql2);
  } finally {
    await sql2.end();
  }
}
