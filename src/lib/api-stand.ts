import type {
  BackupRun,
  BackupState,
  DatabaseAccess,
  DatabaseProblem,
  Health,
  TablePrivileges,
  VersionCheck,
} from "../../shared/api/health.ts";
import { aufruf, json } from "./api-aufruf.ts";

/* Stand des Betriebs (GET /api/betrieb): wirksame Rechte der Datenbankanmeldung und Stand der Sicherung (docs/absicherung.md) */

export type DatenbankProblem = DatabaseProblem;
export type TabellenRechte = TablePrivileges;
export type Datenbankzugriff = DatabaseAccess;
export type BackupLauf = BackupRun;
/** Stand der Sicherung aus dem Backup-Container (server/operations/backup.ts) */
export type BackupStand = BackupState;
export type Betriebsstand = Health;

export const standApi = {
  betrieb: () => aufruf<Betriebsstand>("/api/betrieb"),
  versionCheck: () => aufruf<VersionCheck>("/api/versionspruefung"),
  saveVersionCheck: (an: boolean) => aufruf<VersionCheck>("/api/versionspruefung", { ...json({ an }), method: "PUT" }),
};
