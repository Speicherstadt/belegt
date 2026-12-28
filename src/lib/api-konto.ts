import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type {
  Account,
  BackupCodes,
  PasskeyRegistered,
  QrCode,
  SecondStep,
  TotpEnabled,
  TwoFactorRequirement,
} from "../../shared/api/account.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import type { Role } from "../../shared/roles.ts";
import { aufruf, json } from "./api-aufruf.ts";

/*
 * Konto und zweiter Faktor (docs/anmeldung.md#zwei-faktor): TOTP, Backup-Codes und Passkeys über die Plugins von
 * Better Auth unter /api/auth/, Stand, QR-Code, Pflicht und Zurücksetzen über /api/konto und /api/zwei-faktor.
 */

export type Konto = Serialized<Account>;
/** Antwort auf die Anmeldung mit Passwort, wenn ein zweiter Schritt folgt */
export type ZweiterSchritt = SecondStep;

export const kontoApi = {
  konto: () => aufruf<Konto>("/api/konto"),
  qr: (text: string) => aufruf<QrCode>("/api/konto/qr", json({ text })),
  /** Erzeugt Geheimnis und Backup-Codes; gilt erst nach totpBestaetigen */
  totpAnlegen: (passwort: string) => aufruf<TotpEnabled>("/api/auth/two-factor/enable", json({ password: passwort })),
  /** Bestätigt beim Einrichten oder ist der zweite Schritt der Anmeldung */
  totpPruefen: (code: string) => aufruf<unknown>("/api/auth/two-factor/verify-totp", json({ code })),
  backupCodePruefen: (code: string) => aufruf<unknown>("/api/auth/two-factor/verify-backup-code", json({ code })),
  totpEntfernen: (passwort: string) => aufruf<unknown>("/api/auth/two-factor/disable", json({ password: passwort })),
  backupCodesNeu: (passwort: string) =>
    aufruf<BackupCodes>("/api/auth/two-factor/generate-backup-codes", json({ password: passwort })),
  /** Neuer Passkey: Optionen vom Server, Schlüssel im Browser, Prüfung auf dem Server */
  passkeyHinzufuegen: async (name: string) => {
    const optionen = await aufruf<Parameters<typeof startRegistration>[0]["optionsJSON"]>(
      "/api/auth/passkey/generate-register-options",
    );
    const antwort = await startRegistration({ optionsJSON: optionen });
    return aufruf<PasskeyRegistered>("/api/auth/passkey/verify-registration", json({ response: antwort, name }));
  },
  passkeyUmbenennen: (id: string, name: string) =>
    aufruf<unknown>("/api/auth/passkey/update-passkey", json({ id, name })),
  passkeyEntfernen: (id: string) => aufruf<unknown>("/api/auth/passkey/delete-passkey", json({ id })),
  passkeyAnmelden: async () => {
    const optionen = await aufruf<Parameters<typeof startAuthentication>[0]["optionsJSON"]>(
      "/api/auth/passkey/generate-authenticate-options",
    );
    const antwort = await startAuthentication({ optionsJSON: optionen });
    return aufruf<unknown>("/api/auth/passkey/verify-authentication", json({ response: antwort }));
  },
  zweiFaktorPflicht: () => aufruf<TwoFactorRequirement>("/api/zwei-faktor"),
  zweiFaktorPflichtSetzen: (rollen: Role[]) =>
    aufruf<TwoFactorRequirement>("/api/zwei-faktor", { ...json({ rollen }), method: "PUT" }),
  zweiFaktorZuruecksetzen: (id: string) =>
    aufruf<unknown>(`/api/zugaenge/${encodeURIComponent(id)}/zwei-faktor-zuruecksetzen`, { method: "POST" }),
};
