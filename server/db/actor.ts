import { akteurEinstellung } from "@speicherstadt/gobd-kern/sql";
import { sql } from "drizzle-orm";
import type { Database } from "./client.ts";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const EINSTELLUNG = akteurEinstellung("belegt");

/** Transaktion, deren Änderungen das Audit-Log dem Akteur zuschreibt (Einstellung belegt.actor) */
export function withActor<T>(db: Database, actor: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config(${EINSTELLUNG}, ${actor}, true)`);
    return work(tx);
  });
}
