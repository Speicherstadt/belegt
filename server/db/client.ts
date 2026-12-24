import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * Ohne JIT: Die Sicht eines Mitarbeiters (server/zugang/sicht.ts) ergibt lange Abfragen, die in Millisekunden laufen,
 * aber Postgres schätzt sie teuer und übersetzt sie jedes Mal erst, bei 60.000 Dokumenten über zwei Sekunden lang
 */
export const CONNECTION = { jit: "off" };

/** Verbindung zur Datenbank; eine je Prozess */
export function verbinden(url: string) {
  const sql = postgres(url, { max: 10, onnotice: () => {}, connection: CONNECTION });
  return { sql, db: drizzle(sql) };
}

export type Datenbank = ReturnType<typeof verbinden>["db"];
