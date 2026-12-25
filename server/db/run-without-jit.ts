import { type SQL, sql } from "drizzle-orm";
import type { Datenbank } from "./client.ts";

/**
 * Führt eine Abfrage ohne JIT aus. Postgres überschätzt eine eingeschränkte Sicht weit und übersetzt sie deshalb erst
 * in Maschinencode: über eine Sekunde für eine Abfrage, die ohne das ein Zehntel davon dauert
 */
export const runWithoutJit = <T extends Record<string, unknown>>(db: Datenbank, query: SQL) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`set local jit = off`);
    return tx.execute<T>(query);
  });
