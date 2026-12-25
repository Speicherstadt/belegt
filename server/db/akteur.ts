import { akteurEinstellung } from "@speicherstadt/gobd-kern/sql";
import { sql } from "drizzle-orm";
import type { Datenbank } from "./client.ts";

export type Tx = Parameters<Parameters<Datenbank["transaction"]>[0]>[0];

const EINSTELLUNG = akteurEinstellung("belegt");

/**
 * Nimmt die Sperre des Audit-Logs, die sonst erst der Trigger des ersten Eintrags nimmt (belegt_audit_chain). Wer die
 * Ordnung eines Dokuments ändert, nimmt sie vor den Zeilen: Hielte einer eine Zeile und wartete auf die Sperre, der
 * andere umgekehrt, bräche Postgres eine der Änderungen ab
 */
export const lockAuditLog = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('belegt.audit_chain'))`);

/** Transaktion, deren Änderungen das Audit-Log dem Akteur zuschreibt (Einstellung belegt.actor) */
export function mitAkteur<T>(db: Datenbank, akteur: string, arbeit: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config(${EINSTELLUNG}, ${akteur}, true)`);
    return arbeit(tx);
  });
}
