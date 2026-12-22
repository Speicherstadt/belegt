import { desc, sql } from "drizzle-orm";
import type { ChainCheck } from "../../shared/api/operations.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { kettenpruefungen } from "../db/schema.ts";
import { type Befund, pruefen } from "../dokumente/dokumente.ts";

/*
 * Prüfung von Hash-Kette, Kopf und Siegeln als gespeicherter Lauf (docs/pruefung.md#taegliche-pruefung): Der Worker
 * prüft einmal am Tag, der Inhaber auf Wunsch; Startseite und Benachrichtigung lesen den letzten Lauf. Die Prüfung
 * selbst liest das ganze Audit-Log und wird mit ihm langsamer, deshalb nicht bei jedem Aufruf der Startseite.
 */

/** Name der Sperre in Postgres, die ein Lauf bis zum Ende seiner Transaktion hält */
export const CHAIN_CHECK_LOCK = "belegt_kettenpruefung";

/** Abstand der Läufe im Worker */
export const CHAIN_CHECK_INTERVAL_HOURS = 24;

const toChainCheck = (z: typeof kettenpruefungen.$inferSelect): ChainCheck => ({
  geprueftAm: z.geprueftAm.toISOString(),
  ok: z.ok,
  befunde: z.befunde,
  befundListe: z.befundListe as Befund[],
  eintraege: z.eintraege,
  dauerMs: z.dauerMs,
  ausgeloestVon: z.ausgeloestVon,
});

/**
 * Prüft jetzt und speichert das Ergebnis; akteur steht im Lauf und im Audit-Log. Es läuft höchstens eine Prüfung
 * zugleich, über alle Prozesse (Sperre in Postgres bis zum Ende der Transaktion): Läuft schon eine, kommt null zurück,
 * statt die ganze Kette ein weiteres Mal zu lesen. Mit dueAt prüft sie nur, wenn der letzte Lauf zu diesem
 * Zeitpunkt fällig ist; so prüfen zwei Worker nicht kurz nacheinander dasselbe.
 */
export async function checkChain(
  db: Datenbank,
  actor: string,
  { dueAt }: { dueAt?: Date } = {},
): Promise<ChainCheck | null> {
  return mitAkteur(db, actor, async (tx) => {
    const [lock] = await tx.execute<{ frei: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${CHAIN_CHECK_LOCK}, 0)) as frei`,
    );
    if (!lock?.frei) return null;
    if (dueAt && !isChainCheckDue(await latestChainCheck(tx), dueAt)) return null;
    const startedAt = performance.now();
    const findings = await pruefen(tx);
    const [count] = await tx.execute<{ eintraege: string }>(sql`select count(*) as eintraege from audit_log`);
    const [row] = await tx
      .insert(kettenpruefungen)
      .values({
        ok: findings.length === 0,
        befunde: findings.length,
        befundListe: findings,
        eintraege: Number(count?.eintraege ?? 0),
        dauerMs: Math.round(performance.now() - startedAt),
        ausgeloestVon: actor,
      })
      .returning();
    return toChainCheck(row!);
  });
}

/** Der neueste Lauf, null vor dem ersten */
export async function latestChainCheck(db: Datenbank | Tx): Promise<ChainCheck | null> {
  const [row] = await db.select().from(kettenpruefungen).orderBy(desc(kettenpruefungen.id)).limit(1);
  return row ? toChainCheck(row) : null;
}

/** Ob der Worker wieder prüfen soll: noch nie, oder der letzte Lauf ist älter als der Abstand */
export function isChainCheckDue(latest: ChainCheck | null, now: Date): boolean {
  return !latest || now.getTime() - new Date(latest.geprueftAm).getTime() >= CHAIN_CHECK_INTERVAL_HOURS * 3_600_000;
}
