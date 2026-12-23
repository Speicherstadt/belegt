import type { DatabaseAccess } from "../../server/db/permissions.ts";

/* Stand des Betriebs (GET /api/betrieb): Rechte der Datenbankanmeldung und Sicherung (docs/betrieb.md) */

export type {
  AccessProblem as DatabaseProblem,
  DatabaseAccess,
  TablePermissions as TablePrivileges,
} from "../../server/db/permissions.ts";

export type BackupKind = "backup" | "restore_check";

export interface BackupRun {
  am: string;
  ok: boolean;
  snapshot: string | null;
  bytes: number | null;
  meldung: string;
  ziel: string | null;
  zeitplan: string | null;
}

/** Stand der Sicherung aus dem Backup-Container (server/operations/backup.ts) */
export interface BackupState {
  /** keins: noch nie ein Lauf; fehler: der letzte Lauf einer Art schlug fehl; veraltet: kein Backup seit zwei Tagen */
  zustand: "keins" | "ok" | "veraltet" | "fehler";
  /** Kein erfolgreiches Backup seit zwei Tagen, auch wenn der Zustand wegen eines Fehlschlags „fehler“ ist */
  ueberfaellig: boolean;
  letztesBackup: BackupRun | null;
  letzterTest: BackupRun | null;
  /** Der letzte Lauf je Art, wenn er fehlschlug */
  fehlgeschlagen: { art: BackupKind; lauf: BackupRun }[];
}

export interface Health {
  datenbank: DatabaseAccess;
  backup: BackupState;
}
