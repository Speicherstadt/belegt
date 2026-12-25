import type { Context, Hono } from "hono";
import { z } from "zod";
import { MAX_SCOPE_ADDRESSES, PERMISSIONS, scopeAddress } from "../../shared/roles.ts";

export { auditActorFor as akteur, MAX_UPLOAD, todayInBerlin as heute, VERSION } from "../runtime.ts";

import type { PdfReader } from "@speicherstadt/pdf";
import type { Angemeldet, Auth } from "../auth.ts";
import type { Versender } from "../benachrichtigungen/versand.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import type { OeffnenMit } from "../freigabe/freigabe.ts";
import type { Oeffnen } from "../mail/abruf.ts";
import type { OAuthKonfig } from "../mail/oauth.ts";

/** Was die HTTP-Schnittstelle von außen bekommt */
export type AppUmgebung = Umgebung & {
  auth: Auth;
  schluessel?: Buffer;
  oeffnen?: Oeffnen;
  abrufMinuten?: number;
  /** Wie lange die Prüfung beim Anlegen eines Postfachs höchstens dauert (ms); Tests setzen es kurz */
  pruefZeitMs?: number;
  /** Bei Microsoft und Google registrierte Apps für IMAP mit OAuth */
  oauth?: OAuthKonfig;
  /** HTTP nach außen (OAuth); Tests geben eigenes */
  abfragen?: (url: string, init: RequestInit) => Promise<Response>;
  /** Name des OIDC-Anbieters, wenn die Anmeldung darüber eingerichtet ist */
  oidcName?: string;
  /** Die Dateien liegen in einem S3-Bucket mit Object Lock (für die Verfahrensdokumentation) */
  objektsperre?: boolean;
  /** Originale im S3-Bucket sind clientseitig verschlüsselt (S3_SCHLUESSEL; für die Verfahrensdokumentation) */
  s3Verschluesselt?: boolean;
  /** Sprachmodell für Vorschläge, wenn eingerichtet (für die Verfahrensdokumentation) */
  kiModell?: { modell: string; host: string };
  /** E-Rechnungen werden mit dem Validator der KoSIT geprüft (VALIDATOR_URL; Filter und Verfahrensdokumentation) */
  erechnungPruefung?: boolean;
  /** Ordner der Originale (DOCUMENTS_DIR), wenn sie nicht in S3 liegen: für die Belegung auf der Startseite */
  speicherOrdner?: string;
  /** Der Worker überwacht einen Eingangsordner (für die Verfahrensdokumentation) */
  eingangsordner?: boolean;
  /** Code auf Trennblättern (TRENNBLATT_CODE), Vorgabe BELEGT-TRENNER */
  trennblattCode?: string;
  /** Origin, der Belegt in einem Frame zeigen darf */
  embedOrigin?: string;
  /** App für „Öffnen mit …“ (Name und Adresse mit {url}), wenn eingerichtet */
  oeffnenMit?: OeffnenMit;
  /** Ordner für hochgeladene Exporte aus Paperless-ngx (IMPORT_ORDNER), den Server und Worker teilen */
  importOrdner?: string;
  /** Größte Datei eines Exports in Bytes (IMPORT_MAX_GB) */
  importMax?: number;
  /** Ordner der gebauten Oberfläche; ohne ihn liefert der Server nur die Schnittstelle (Entwicklung mit Vite) */
  oberflaeche?: string;
  /** Versand von Benachrichtigungen per Mail (MAIL_SMTP_URL), für die Testmail; ohne ihn keine Mails */
  mail?: { versender: Versender; absender: string };
  /** Leser für die Seiten der Vorschau (server/pdf/leser.ts); Tests geben einen mit engen Grenzen */
  pdfLeser?: PdfReader;
  /** Adresse des Clients einer Anfrage (server/http/client-ip.ts); ohne sie, etwa in Tests, keine */
  clientIp?: (req: Request) => string | undefined;
  /** Setzt, nach wie vielen Sekunden ohne Daten die Verbindung endet, 0 nie (server/http/long-requests.ts) */
  longRequest?: (req: Request, idleSeconds: number) => void;
};
type AppEnv = {
  Variables: {
    nutzer: Angemeldet;
    /** Die Route trägt ihre Zugriffe selbst ein (accessReporter in access-log.ts) */
    accessReported?: boolean;
  };
};
export type App = Hono<AppEnv>;
export type AppContext = Context<AppEnv>;

/**
 * Typen, die der Browser gefahrlos anzeigen kann; kein SVG und kein HTML, die Skripte enthalten könnten, und kein PDF:
 * Fremde PDFs zeigt die Oberfläche als Seitenbilder (seitenbilder.ts), das PDF selbst gibt es nur als Download
 */
export const ANSICHT = new Set(["image/jpeg", "image/png", "image/webp"]);

export const Id = z.uuid();

/** Die Formulardaten einer Anfrage, leer, wenn ihr Inhalt keine sind; andere Fehler beim Lesen gehen weiter */
export const readForm = (c: AppContext): Promise<FormData> =>
  c.req.formData().catch((err: unknown) => {
    if (err instanceof TypeError) return new FormData();
    throw err;
  });

/** Nur der Inhaber mit Sitzung, kein Programm mit Token (Aktionen im Postfach, Webhooks) */
export const nurInhaber = (n: Angemeldet) => n.role === "inhaber" && !n.token;

export const Zeitraum = z.object({ von: z.iso.date(), bis: z.iso.date() });
/** Sichtbereich eines Mitarbeiters (shared/roles.ts); fehlende Listen sind leer */
const Ids = z.array(z.uuid()).max(200).default([]);
export const SichtbereichEingabe = z.object({
  tags: Ids,
  dokumenttypen: Ids,
  korrespondenten: Ids,
  ohneTags: Ids,
  ohneOrdnung: z.boolean().default(false),
  mailadressen: z
    .array(
      z.string().transform((text, ctx) => {
        const address = scopeAddress(text);
        if (!address) ctx.addIssue({ code: "custom", message: "Keine Mailadresse" });
        return address ?? "";
      }),
    )
    .max(MAX_SCOPE_ADDRESSES)
    .transform((addresses) => [...new Set(addresses)])
    .default([]),
  nurEigeneMails: z.boolean().default(false),
});
/** „Nur eigene Mails“ braucht eine Adresse und verträgt keine andere Auswahl, sonst wäre nicht klar, was gilt */
const EindeutigerSichtbereich = SichtbereichEingabe.refine(
  (b) =>
    !b.nurEigeneMails ||
    (b.mailadressen.length > 0 &&
      !b.ohneOrdnung &&
      !b.tags.length &&
      !b.dokumenttypen.length &&
      !b.korrespondenten.length),
);
export const MitarbeiterEingabe = z.object({ recht: z.enum(PERMISSIONS), sichtbereich: EindeutigerSichtbereich });
export const ZugangEingabe = z.discriminatedUnion("rolle", [
  z.object({ rolle: z.literal("steuerberatung") }),
  z.object({ rolle: z.literal("pruefer"), zeitraum: Zeitraum }),
  z.object({ rolle: z.literal("mitarbeiter"), ...MitarbeiterEingabe.shape }),
]);

/** Dateiname für filename* nach RFC 8187: encodeURIComponent lässt ' ( ) * stehen, die dort nicht erlaubt sind */
export const dateinameKodiert = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (z) => `%${z.charCodeAt(0).toString(16).toUpperCase()}`);
