import { and, desc, eq } from "drizzle-orm";
import type { BackupKind, BackupRun, BackupState } from "../../shared/api/health.ts";
import type { Database } from "../db/client.ts";
import { backupStatus } from "../db/schema.ts";

/*
 * Stand der Sicherung aus backup_status, die der Backup-Container (deploy/backup) nach jedem Lauf schreibt: Backup und
 * Test-Restore. Die App liest nur.
 */

/** Ein Backup am Tag; ein ausgefallener Lauf ist noch kein Grund zur Warnung */
export const BACKUP_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

const KINDS: BackupKind[] = ["backup", "restore_check"];

async function latestRun(db: Database, kind: BackupKind, ok?: boolean): Promise<BackupRun | null> {
  const t = backupStatus;
  const [z] = await db
    .select({
      am: t.am,
      ok: t.ok,
      snapshot: t.snapshot,
      bytes: t.bytes,
      meldung: t.meldung,
      ziel: t.ziel,
      zeitplan: t.zeitplan,
    })
    .from(t)
    .where(ok === undefined ? eq(t.art, kind) : and(eq(t.art, kind), eq(t.ok, ok)))
    .orderBy(desc(t.am), desc(t.id))
    .limit(1);
  return z ? { ...z, am: z.am.toISOString() } : null;
}

export async function backupState(db: Database, now = new Date()): Promise<BackupState> {
  const [lastBackup, lastTest, ...latest] = await Promise.all([
    latestRun(db, "backup", true),
    latestRun(db, "restore_check", true),
    ...KINDS.map((kind) => latestRun(db, kind)),
  ]);
  const failed = KINDS.flatMap((kind, i) => {
    const run = latest[i];
    return run && !run.ok ? [{ art: kind, lauf: run }] : [];
  });
  const none = latest.every((l) => !l);
  const overdue = !none && (!lastBackup || now.getTime() - new Date(lastBackup.am).getTime() > BACKUP_MAX_AGE_MS);
  const health = none ? "keins" : failed.length ? "fehler" : overdue ? "veraltet" : "ok";
  return {
    zustand: health,
    ueberfaellig: overdue,
    letztesBackup: lastBackup ?? null,
    letzterTest: lastTest ?? null,
    fehlgeschlagen: failed,
  };
}
