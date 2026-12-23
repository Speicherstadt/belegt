import type { Hono } from "hono";
import { z } from "zod";
import { PERMISSIONS } from "../../shared/roles.ts";

export { akteur, heute, MAX_UPLOAD, VERSION } from "../grundlagen.ts";

import type { PdfReader } from "@speicherstadt/pdf";
import type { Auth, AuthenticatedUser } from "../auth.ts";
import type { Versender } from "../benachrichtigungen/versand.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import type { OeffnenMit } from "../freigabe/freigabe.ts";
import type { Oeffnen } from "../mail/abruf.ts";
import type { OAuthKonfig } from "../mail/oauth.ts";

/** Was die HTTP-Schnittstelle von außen bekommt */
export type AppEnvironment = Umgebung & {
  auth: Auth;
  encryptionKey?: Buffer;
  openMailbox?: Oeffnen;
  pollIntervalMinutes?: number;
  /** Wie lange die Prüfung beim Anlegen eines Postfachs höchstens dauert (ms); Tests setzen es kurz */
  mailboxCheckTimeoutMs?: number;
  /** Bei Microsoft und Google registrierte Apps für IMAP mit OAuth */
  oauth?: OAuthKonfig;
  /** HTTP nach außen (OAuth); Tests geben eigenes */
  fetchRequest?: (url: string, init: RequestInit) => Promise<Response>;
  /** Name des OIDC-Anbieters, wenn die Anmeldung darüber eingerichtet ist */
  oidcName?: string;
  /** Die Dateien liegen in einem S3-Bucket mit Object Lock (für die Verfahrensdokumentation) */
  objectLock?: boolean;
  /** Originale im S3-Bucket sind clientseitig verschlüsselt (S3_SCHLUESSEL; für die Verfahrensdokumentation) */
  s3Encrypted?: boolean;
  /** Sprachmodell für Vorschläge, wenn eingerichtet (für die Verfahrensdokumentation) */
  aiModel?: { model: string; host: string };
  /** E-Rechnungen werden mit dem Validator der KoSIT geprüft (VALIDATOR_URL; Filter und Verfahrensdokumentation) */
  invoiceValidation?: boolean;
  /** Ordner der Originale (DOCUMENTS_DIR), wenn sie nicht in S3 liegen: für die Belegung auf der Startseite */
  storageDirectory?: string;
  /** Der Worker überwacht einen Eingangsordner (für die Verfahrensdokumentation) */
  inboxFolder?: boolean;
  /** Code auf Trennblättern (TRENNBLATT_CODE), Vorgabe BELEGT-TRENNER */
  separatorSheetCode?: string;
  /** Origin, der Belegt in einem Frame zeigen darf */
  embedOrigin?: string;
  /** App für „Öffnen mit …“ (Name und Adresse mit {url}), wenn eingerichtet */
  openWith?: OeffnenMit;
  /** Ordner für hochgeladene Exporte aus Paperless-ngx (IMPORT_ORDNER), den Server und Worker teilen */
  importDirectory?: string;
  /** Größte Datei eines Exports in Bytes (IMPORT_MAX_GB) */
  importMaxBytes?: number;
  /** Ordner der gebauten Oberfläche; ohne ihn liefert der Server nur die Schnittstelle (Entwicklung mit Vite) */
  frontendDirectory?: string;
  /** Versand von Benachrichtigungen per Mail (MAIL_SMTP_URL), für die Testmail; ohne ihn keine Mails */
  mail?: { versender: Versender; absender: string };
  /** Leser für die Seiten der Vorschau (server/pdf/leser.ts); Tests geben einen mit engen Grenzen */
  pdfReader?: PdfReader;
  /** Adresse des Clients einer Anfrage (server/http/client-ip.ts); ohne sie, etwa in Tests, keine */
  clientIp?: (req: Request) => string | undefined;
};
export type App = Hono<{ Variables: { nutzer: AuthenticatedUser } }>;

/**
 * Typen, die der Browser gefahrlos anzeigen kann; kein SVG und kein HTML, die Skripte enthalten könnten, und kein PDF:
 * Fremde PDFs zeigt die Oberfläche als Seitenbilder (seitenbilder.ts), das PDF selbst gibt es nur als Download
 */
export const INLINE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export const Id = z.uuid();

/** Nur der Inhaber mit Sitzung, kein Programm mit Token (Aktionen im Postfach, Webhooks) */
export const isOwner = (n: AuthenticatedUser) => n.role === "inhaber" && !n.token;

export const DateRangeInput = z.object({ von: z.iso.date(), bis: z.iso.date() });
/** Sichtbereich eines Mitarbeiters (shared/roles.ts); fehlende Listen sind leer */
const Ids = z.array(z.uuid()).max(200).default([]);
export const ScopeInput = z.object({
  tags: Ids,
  dokumenttypen: Ids,
  korrespondenten: Ids,
  ohneTags: Ids,
  ohneOrdnung: z.boolean().default(false),
});
export const EmployeeInput = z.object({ recht: z.enum(PERMISSIONS), sichtbereich: ScopeInput });
export const InvitationInput = z.discriminatedUnion("rolle", [
  z.object({ rolle: z.literal("steuerberatung") }),
  z.object({ rolle: z.literal("pruefer"), zeitraum: DateRangeInput }),
  z.object({ rolle: z.literal("mitarbeiter"), ...EmployeeInput.shape }),
]);

/** Dateiname für filename* nach RFC 8187: encodeURIComponent lässt ' ( ) * stehen, die dort nicht erlaubt sind */
export const encodeFileName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (z) => `%${z.charCodeAt(0).toString(16).toUpperCase()}`);
