import type { apiTokens, einladungen, user } from "../../server/db/schema.ts";
import type { Permission, Role, Scope } from "../roles.ts";

/* Antworten zu Anmeldung, Einladungen, Zugängen und API-Tokens (docs/api.md) */

/** GET /api/ich: wer angemeldet ist */
export interface Me {
  id: string;
  email: string;
  role: Role;
  /** Nur beim Prüfer: was er sehen darf */
  zeitraum?: { von: string; bis: string };
  /** Nur beim Mitarbeiter: was er sehen darf und ob er darin bearbeitet (server/zugang/sicht.ts) */
  sichtbereich?: Scope;
  recht?: Permission;
  /** Die Pflicht zum zweiten Faktor gilt, und diese Sitzung hat keinen: erst einrichten (server/access/two-factor.ts) */
  zweiFaktorEinrichten?: boolean;
  /** Nur wenn der Inhaber es eingeschaltet hat: Zugriffe auf Dokumente werden protokolliert, so viele Tage lang */
  zugriffsprotokoll?: { tage: number };
  /** Nur bei einem Programm mit API-Token */
  token?: { name: string; recht: "lesen" | "schreiben" };
}

/** GET /api/status, öffentlich */
export interface Status {
  eingerichtet: boolean;
  oidc: { name: string } | null;
  embedOrigin: string | null;
  version: string;
  oeffnenMit: { name: string } | null;
  /** E-Rechnungen werden mit dem KoSIT-Validator geprüft */
  erechnungPruefung: boolean;
}

type InvitationRow = typeof einladungen.$inferSelect;

export type Invitation = Omit<InvitationRow, "tokenHash">;

/** GET /api/einladung/:token: ob ein Einladungslink noch gilt und für welche Rolle; das Recht nur bei Mitarbeitern */
export type OpenInvitation = Pick<InvitationRow, "rolle" | "zeitraumVon" | "zeitraumBis"> & { recht?: Permission };

/** POST /api/einladungen: das Token steht nur in dieser Antwort, im Pfad des Links */
export type NewInvitation = Invitation & { pfad: string };

/** Stand des zweiten Faktors eines Zugangs */
export interface TwoFactorState {
  totp: boolean;
  passkeys: number;
}

export type ListedInvitation = Pick<
  InvitationRow,
  | "id"
  | "rolle"
  | "zeitraumVon"
  | "zeitraumBis"
  | "recht"
  | "sichtbereich"
  | "erstelltAm"
  | "gueltigBis"
  | "eingeloestAm"
  | "eingeloestVon"
  | "zurueckgezogenAm"
>;

type UserRow = typeof user.$inferSelect;

export type ListedAccess = Pick<
  UserRow,
  "id" | "email" | "zeitraumVon" | "zeitraumBis" | "recht" | "sichtbereich" | "entzogenAm"
> & {
  rolle: UserRow["role"];
  erstelltAm: UserRow["createdAt"];
  /** Das Konto hat ein Passwort; sonst gibt es keins zurückzusetzen */
  passwort: boolean;
};

export interface Accesses {
  einladungen: ListedInvitation[];
  zugaenge: ListedAccess[];
}

/** GET /api/zugaenge: dazu je Zugang der Stand des zweiten Faktors */
export interface AccessesWithTwoFactor {
  einladungen: ListedInvitation[];
  zugaenge: (ListedAccess & { zweiFaktor: TwoFactorState })[];
}

export type ApiToken = Omit<typeof apiTokens.$inferSelect, "tokenHash">;

/** POST /api/tokens: den Klartext gibt es nur in dieser Antwort */
export type NewApiToken = ApiToken & { klartext: string };

/** POST /api/zugaenge/:id/passwort-zuruecksetzen: der Pfad des Links, nur einmal */
export interface PasswordResetLink {
  pfad: string;
}
