import type { Datenbankzugriff } from "../../server/db/rollen.ts";

/* Stand des Betriebs (GET /api/betrieb): Rechte der Datenbankanmeldung und Sicherung (docs/betrieb.md) */

export type {
  Datenbankzugriff as DatabaseAccess,
  Problem as DatabaseProblem,
  TabellenRechte as TablePrivileges,
} from "../../server/db/rollen.ts";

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

/** GET und PUT /api/versionspruefung (server/version-check/version-check.ts) */
export interface VersionCheck {
  an: boolean;
  installiert: string;
  /** Letzte Antwort von GitHub; null, solange es keine gibt oder der Hinweis aus ist */
  geprueftAm: string | null;
  neu: { version: string /** Adresse der Release-Hinweise */; hinweise: string } | null;
}

export interface Health {
  datenbank: Datenbankzugriff;
  backup: BackupState;
}
