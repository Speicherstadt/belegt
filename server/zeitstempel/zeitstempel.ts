import { desc, eq, sql } from "drizzle-orm";
import type { Timestamp } from "../../shared/api/operations.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { timestampsTable } from "../db/schema.ts";
import { type Abfragen, zeitstempelHolen } from "./rfc3161.ts";

/**
 * Holt einen Zeitstempel über den Kopf der Hash-Kette, wenn seit dem letzten etwas dazukam. Der Eintrag des Zeitstempels
 * selbst (und sein Siegel) zählt dabei nicht, sonst holte jeder Lauf einen neuen.
 */
export async function zeitstempelSetzen(
  db: Database,
  dienst: string,
  { abfragen, abstandStunden = 0 }: { abfragen?: Abfragen; abstandStunden?: number } = {},
) {
  const [letzter] = await db
    .select({ seq: timestampsTable.seq, zeit: timestampsTable.zeit })
    .from(timestampsTable)
    .orderBy(desc(timestampsTable.seq))
    .limit(1);
  // Höchstens einer je Abstand (im Worker einer am Tag)
  if (letzter && Date.now() - letzter.zeit.getTime() < abstandStunden * 3_600_000) return null;
  const [neu] = await db.execute<{ ja: boolean }>(sql`
    select exists (
      select 1 from audit_log a
       where a.seq > ${letzter?.seq ?? 0}
         and a.table_name <> 'zeitstempel'
         and not (a.table_name = 'seals' and a.new_value ->> 'table_name' = 'zeitstempel')) as ja`);
  if (!neu?.ja) return null;
  const [kopf] = await db.execute<{ seq: string; hash: string }>(
    sql`select seq, encode(hash, 'hex') as hash from audit_chain where id = 1`,
  );
  if (!kopf) return null;
  const z = await zeitstempelHolen(dienst, Buffer.from(kopf.hash, "hex"), abfragen);
  const [zeile] = await withActor(db, "system:zeitstempel", (tx) =>
    tx
      .insert(timestampsTable)
      .values({
        seq: Number(kopf.seq),
        hash: kopf.hash,
        dienst,
        zeit: z.zeit,
        seriennummer: z.seriennummer,
        token: Buffer.from(z.token),
      })
      .returning({ id: timestampsTable.id, seq: timestampsTable.seq, zeit: timestampsTable.zeit }),
  );
  return zeile!;
}

export async function listen(db: Database): Promise<Timestamp[]> {
  return db
    .select({
      id: timestampsTable.id,
      seq: timestampsTable.seq,
      hash: timestampsTable.hash,
      dienst: timestampsTable.dienst,
      zeit: timestampsTable.zeit,
      seriennummer: timestampsTable.seriennummer,
    })
    .from(timestampsTable)
    .orderBy(desc(timestampsTable.seq));
}

export async function token(db: Database, id: string) {
  const [z] = await db
    .select({ token: timestampsTable.token, seq: timestampsTable.seq })
    .from(timestampsTable)
    .where(eq(timestampsTable.id, id));
  return z ?? null;
}
