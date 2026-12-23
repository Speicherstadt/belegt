import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { pollLeasesTable } from "../db/schema.ts";

/**
 * Höchstens ein Abruf je Postfach, über alle Prozesse, ohne eine Verbindung zu halten: eine Zeile je laufendem Abruf mit
 * der Kennung ihres Laufs. Der Lauf setzt seit neu (herzschlag): je aufgenommener Mail und alle TAKT_MS, auch solange
 * er auf den Server wartet. Eine Zeile, die älter als FRIST ist, stammt von einem abgestürzten Abruf und wird
 * übernommen; der alte Lauf, falls er doch noch lebt, merkt es am Herzschlag und hört auf.
 */
const FRIST = sql`interval '10 minutes'`;
export const TAKT_MS = 60_000;

export type Sperre = { art: "frei"; inhaber: string } | { art: "laeuft" } | { art: "unbekannt" };

/** frei: der Aufruf hält die Sperre jetzt (mit seiner Kennung); laeuft: ein anderer Abruf hält sie; unbekannt: keine Quelle */
export async function sperren(db: Database, quelleId: string): Promise<Sperre> {
  const inhaber = randomUUID();
  const belegt = await db
    .insert(pollLeasesTable)
    .select(sql`select id, ${inhaber}::uuid, now() from quellen where id = ${quelleId}`)
    .onConflictDoUpdate({
      target: pollLeasesTable.quelleId,
      set: { inhaber, seit: sql`now()` },
      setWhere: sql`${pollLeasesTable.seit} < now() - ${FRIST}`,
    })
    .returning({ id: pollLeasesTable.quelleId });
  if (belegt.length) return { art: "frei", inhaber };
  const [q] = await db.execute<{ id: string }>(sql`select id from quellen where id = ${quelleId}`);
  return { art: q ? "laeuft" : "unbekannt" };
}

const meine = (quelleId: string, inhaber: string) =>
  and(eq(pollLeasesTable.quelleId, quelleId), eq(pollLeasesTable.inhaber, inhaber));

/** false: die Sperre gehört dem Lauf nicht mehr */
export async function herzschlag(db: Database, quelleId: string, inhaber: string): Promise<boolean> {
  const zeilen = await db
    .update(pollLeasesTable)
    .set({ seit: sql`now()` })
    .where(meine(quelleId, inhaber))
    .returning({ id: pollLeasesTable.quelleId });
  return zeilen.length > 0;
}

export const freigeben = (db: Database, quelleId: string, inhaber: string) =>
  db.delete(pollLeasesTable).where(meine(quelleId, inhaber));
