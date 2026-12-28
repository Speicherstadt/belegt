import type { Role } from "../roles.ts";

/*
 * Antworten zu Konto und zweitem Faktor (docs/anmeldung.md#zwei-faktor). Was unter /api/auth/ liegt, beantwortet
 * Better Auth; diese Typen beschreiben dessen Antworten, eine eigene Tabelle steht nicht dahinter.
 */

/** GET /api/konto: Stand des eigenen zweiten Faktors; ohne TOTP-Geheimnis und Backup-Codes */
export interface Account {
  totp: boolean;
  passkeys: { id: string; name: string | null; erstelltAm: Date | null }[];
  /** Ohne Passwort (nur über den OIDC-Anbieter) lässt sich TOTP nicht einrichten */
  passwort: boolean;
  pflicht: boolean;
  einrichten: boolean;
}

/** POST /api/konto/qr: der QR-Code als SVG-Pfad */
export interface QrCode {
  groesse: number;
  pfad: string;
}

/** GET und PUT /api/zwei-faktor: für welche Rollen der zweite Faktor Pflicht ist */
export interface TwoFactorRequirement {
  pflicht: Role[];
}

/** Antworten von Better Auth unter /api/auth/ */
export interface TotpEnabled {
  totpURI: string;
  backupCodes: string[];
}

export interface BackupCodes {
  backupCodes: string[];
}

export interface PasskeyRegistered {
  id: string;
}

/** Anmeldung mit Passwort; mit zweitem Faktor kommt statt der Sitzung twoFactorRedirect */
export interface SignIn {
  twoFactorRedirect?: boolean;
}

/** Anmeldung, wenn ein zweiter Schritt folgt */
export interface SecondStep {
  twoFactorRedirect: true;
  twoFactorMethods: string[];
}

/** Weiterleitung zum OIDC-Anbieter */
export interface Redirect {
  url: string;
}

export interface LinkedAccount {
  providerId: string;
}
