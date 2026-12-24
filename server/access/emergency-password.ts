import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { ownsAccountTables } from "./emergency-two-factor.ts";
import { issuePasswordLink } from "./password.ts";
import { findAccessByEmail } from "./two-factor.ts";

/*
 * Notfall: Der Inhaber hat sein Passwort vergessen. Wie bei emergency-two-factor.ts nur mit dem Zugang des Eigentümers der Datenbank:
 *
 *   docker compose exec server bun server/access/emergency-password.ts inhaber@firma.de
 *
 * Braucht MIGRATION_DATABASE_URL und BETTER_AUTH_URL (für die Adresse des Links). Gibt den Link einmal auf stdout aus;
 * er gilt 24 Stunden und einmal, gespeichert ist nur sein Hash, im Audit-Log steht system:notfall. Der zweite Faktor
 * bleibt. Der Link steht nirgends sonst: nicht im Log, nicht in der Datenbank.
 */

export async function createEmergencyPasswordLink(sql: postgres.Sql, email: string, baseUrl: string): Promise<string> {
  if (!(await ownsAccountTables(sql)))
    throw new Error("Nur mit dem Eigentümer der Datenbank (MIGRATION_DATABASE_URL), nicht mit der App-Anmeldung.");
  const db = drizzle(sql);
  const access = await findAccessByEmail(db, email);
  if (!access) throw new Error(`Kein Zugang mit der Adresse ${email}.`);
  const link = await issuePasswordLink(db, access.id, "system:notfall");
  if (!link) throw new Error(`${access.email} hat kein Passwort oder ist entzogen.`);
  return new URL(link, baseUrl).toString();
}

if (import.meta.main) {
  const email = process.argv[2];
  const url = process.env.MIGRATION_DATABASE_URL;
  const baseUrl = process.env.BETTER_AUTH_URL;
  if (!email || !url || !baseUrl) {
    console.error(
      "Aufruf: MIGRATION_DATABASE_URL=… BETTER_AUTH_URL=… bun server/access/emergency-password.ts <E-Mail-Adresse>",
    );
    process.exit(2);
  }
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    console.log(await createEmergencyPasswordLink(sql, email, baseUrl));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
