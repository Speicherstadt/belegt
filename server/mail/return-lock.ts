import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { returnLocks } from "../db/schema-mail.ts";

/*
 * Je Mail legt höchstens ein Vorgang ab, über alle Prozesse; wie beim Abruf (abruf-sperre.ts) eine Zeile mit
 * Lebenszeichen. Eine ohne Lebenszeichen seit FRIST stammt von einem abgestürzten Vorgang und wird übernommen.
 */
const FRIST = sql`interval '5 minutes'`;
const TAKT_MS = 30_000;

/** Führt run aus und hält dabei die Sperre; null: Ein anderer hält sie. isHeld gibt auch ein Lebenszeichen */
export async function withReturnLock<T>(
  db: Datenbank,
  dokumentId: string,
  run: (isHeld: () => Promise<boolean>) => Promise<T>,
): Promise<{ result: T } | null> {
  const inhaber = randomUUID();
  const mine = and(eq(returnLocks.dokumentId, dokumentId), eq(returnLocks.inhaber, inhaber));
  const taken = await db
    .insert(returnLocks)
    .values({ dokumentId, inhaber })
    .onConflictDoUpdate({
      target: returnLocks.dokumentId,
      set: { inhaber, seit: sql`now()` },
      setWhere: sql`${returnLocks.seit} < now() - ${FRIST}`,
    })
    .returning({ id: returnLocks.dokumentId });
  if (!taken.length) return null;
  const isHeld = async () =>
    (await db.update(returnLocks).set({ seit: sql`now()` }).where(mine).returning({ id: returnLocks.dokumentId }))
      .length > 0;
  const beat = setInterval(() => void isHeld().catch(() => {}), TAKT_MS);
  beat.unref();
  try {
    return { result: await run(isHeld) };
  } finally {
    clearInterval(beat);
    // Scheitert das Freigeben, räumt die Frist auf; das Ergebnis bleibt
    await db
      .delete(returnLocks)
      .where(mine)
      .catch(() => {});
  }
}
