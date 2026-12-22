import { desc, eq, sql } from "drizzle-orm";
import type { Timestamp } from "../../shared/api/operations.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { zeitstempel } from "../db/schema.ts";
import { type Fetch, requestTimestamp } from "./rfc3161.ts";

/**
 * Holt einen Zeitstempel über den Kopf der Hash-Kette, wenn seit dem letzten etwas dazukam. Der Eintrag des Zeitstempels
 * selbst (und sein Siegel) zählt dabei nicht, sonst holte jeder Lauf einen neuen.
 */
export async function recordTimestamp(
  db: Datenbank,
  serviceUrl: string,
  { fetchResponse, intervalHours = 0 }: { fetchResponse?: Fetch; intervalHours?: number } = {},
) {
  const [latest] = await db
    .select({ seq: zeitstempel.seq, zeit: zeitstempel.zeit })
    .from(zeitstempel)
    .orderBy(desc(zeitstempel.seq))
    .limit(1);
  // Höchstens einer je Abstand (im Worker einer am Tag)
  if (latest && Date.now() - latest.zeit.getTime() < intervalHours * 3_600_000) return null;
  const [hasNewAuditEntries] = await db.execute<{ ja: boolean }>(sql`
    select exists (
      select 1 from audit_log a
       where a.seq > ${latest?.seq ?? 0}
         and a.table_name <> 'zeitstempel'
         and not (a.table_name = 'seals' and a.new_value ->> 'table_name' = 'zeitstempel')) as ja`);
  if (!hasNewAuditEntries?.ja) return null;
  const [head] = await db.execute<{ seq: string; hash: string }>(
    sql`select seq, encode(hash, 'hex') as hash from audit_chain where id = 1`,
  );
  if (!head) return null;
  const timestamp = await requestTimestamp(serviceUrl, Buffer.from(head.hash, "hex"), fetchResponse);
  const [row] = await mitAkteur(db, "system:zeitstempel", (tx) =>
    tx
      .insert(zeitstempel)
      .values({
        seq: Number(head.seq),
        hash: head.hash,
        dienst: serviceUrl,
        zeit: timestamp.time,
        seriennummer: timestamp.serialNumber,
        token: Buffer.from(timestamp.token),
      })
      .returning({ id: zeitstempel.id, seq: zeitstempel.seq, zeit: zeitstempel.zeit }),
  );
  return row!;
}

export async function listTimestamps(db: Datenbank): Promise<Timestamp[]> {
  return db
    .select({
      id: zeitstempel.id,
      seq: zeitstempel.seq,
      hash: zeitstempel.hash,
      dienst: zeitstempel.dienst,
      zeit: zeitstempel.zeit,
      seriennummer: zeitstempel.seriennummer,
    })
    .from(zeitstempel)
    .orderBy(desc(zeitstempel.seq));
}

export async function loadTimestampToken(db: Datenbank, id: string) {
  const [row] = await db
    .select({ token: zeitstempel.token, seq: zeitstempel.seq })
    .from(zeitstempel)
    .where(eq(zeitstempel.id, id));
  return row ?? null;
}
