import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { abrufSperren } from "../db/schema.ts";

/**
 * Höchstens ein Abruf je Postfach, über alle Prozesse, ohne eine Verbindung zu halten: eine Zeile je laufendem Abruf mit
 * der Kennung ihres Laufs. Der Lauf setzt seit neu (renewPollLease): je aufgenommener Mail und alle LEASE_HEARTBEAT_MS, auch solange
 * er auf den Server wartet. Eine Zeile, die älter als LEASE_DURATION ist, stammt von einem abgestürzten Abruf und wird
 * übernommen; der alte Lauf, falls er doch noch lebt, merkt es am Herzschlag und hört auf.
 */
const LEASE_DURATION = sql`interval '10 minutes'`;
export const LEASE_HEARTBEAT_MS = 60_000;

export type PollLease = { state: "frei"; owner: string } | { state: "laeuft" } | { state: "unbekannt" };

/** frei: der Aufruf hält die Sperre jetzt (mit seiner Kennung); laeuft: ein anderer Abruf hält sie; unbekannt: keine Quelle */
export async function acquirePollLease(db: Datenbank, sourceId: string): Promise<PollLease> {
  const owner = randomUUID();
  const acquired = await db
    .insert(abrufSperren)
    .select(sql`select id, ${owner}::uuid, now() from quellen where id = ${sourceId}`)
    .onConflictDoUpdate({
      target: abrufSperren.quelleId,
      set: { inhaber: owner, seit: sql`now()` },
      setWhere: sql`${abrufSperren.seit} < now() - ${LEASE_DURATION}`,
    })
    .returning({ id: abrufSperren.quelleId });
  if (acquired.length) return { state: "frei", owner: owner };
  const [q] = await db.execute<{ id: string }>(sql`select id from quellen where id = ${sourceId}`);
  return { state: q ? "laeuft" : "unbekannt" };
}

const leaseMatches = (sourceId: string, owner: string) =>
  and(eq(abrufSperren.quelleId, sourceId), eq(abrufSperren.inhaber, owner));

/** false: die Sperre gehört dem Lauf nicht mehr */
export async function renewPollLease(db: Datenbank, sourceId: string, owner: string): Promise<boolean> {
  const rows = await db
    .update(abrufSperren)
    .set({ seit: sql`now()` })
    .where(leaseMatches(sourceId, owner))
    .returning({ id: abrufSperren.quelleId });
  return rows.length > 0;
}

export const releasePollLease = (db: Datenbank, sourceId: string, owner: string) =>
  db.delete(abrufSperren).where(leaseMatches(sourceId, owner));
