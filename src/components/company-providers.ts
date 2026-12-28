import type { CompanyAccessCheckReason } from "../../shared/api/operations.ts";
import type { CompanyProvider } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";

/* Texte und Felder der Firmenpostfächer je Anbieter; Ablauf und Aufbau der Karte sind gleich (CompanyMailboxes.tsx) */

export type Problem = { titel: string; tun: string; feld: string | null; knopf: string };

export interface AccessField {
  name: string;
  label: string;
  hilfe: string;
  /** file: Der Inhalt der Datei geht als Text mit */
  type?: "password" | "email" | "file";
  /** Beim Ändern vorbelegt */
  wert?: string;
}

interface ProviderTexts {
  name: string;
  doku: string;
  /** Steht immer auf der Karte */
  hinweis?: () => string;
  einleitung: () => string;
  dokuText: () => string;
  felder: (vorhanden: { mandant: string; clientId: string } | null) => AccessField[];
  /** Je Grund der Prüfung: was ist, was hilft, welches Feld */
  probleme: () => Record<CompanyAccessCheckReason, Problem>;
  /** Es sind noch Postfächer einer anderen Firma angebunden */
  andereFirma: (mandant: string) => Problem;
  stand: (werte: { mandant: string; wann: string }) => string;
  alleOrdner: () => string;
  alleOrdnerHilfe: () => string;
  einzelne: () => string;
  einzelneHilfe: () => string;
  entfernen: () => string;
}

const microsoft: ProviderTexts = {
  name: "Microsoft 365",
  doku: "https://belegt.store/firmenpostfaecher.html",
  einleitung: m.company_mail_lede,
  dokuText: m.company_mail_docs,
  felder: (vorhanden) => [
    { name: "mandant", label: m.company_mail_tenant(), hilfe: m.company_mail_tenant_help(), wert: vorhanden?.mandant },
    {
      name: "clientId",
      label: m.company_mail_client(),
      hilfe: m.company_mail_client_help(),
      wert: vorhanden?.clientId,
    },
    { name: "geheimnis", label: m.company_mail_secret(), hilfe: m.company_mail_secret_help(), type: "password" },
    { name: "postfach", label: m.company_mail_probe(), hilfe: m.company_mail_probe_help(), type: "email" },
  ],
  probleme: () => ({
    app: {
      titel: m.company_mail_err_app_title(),
      tun: m.company_mail_err_app_do(),
      feld: "geheimnis",
      knopf: m.company_mail_err_app_action(),
    },
    verzeichnis: {
      titel: m.company_mail_err_verzeichnis_title(),
      tun: m.company_mail_err_verzeichnis_do(),
      feld: null,
      knopf: m.offline_retry(),
    },
    postfach: {
      titel: m.company_mail_err_postfach_title(),
      tun: m.company_mail_err_postfach_do(),
      feld: "postfach",
      knopf: m.company_mail_err_postfach_action(),
    },
  }),
  andereFirma: (mandant) => ({
    titel: m.company_mail_err_tenant_title(),
    tun: m.company_mail_err_tenant_do({ mandant }),
    feld: "mandant",
    knopf: m.company_mail_err_tenant_action(),
  }),
  stand: m.company_mail_state,
  alleOrdner: m.company_mail_folders_all,
  alleOrdnerHilfe: m.company_mail_folders_all_help,
  einzelne: m.company_mail_folders_some,
  einzelneHilfe: m.company_mail_folders_help,
  entfernen: m.company_mail_remove_text,
};

const google: ProviderTexts = {
  name: "Google Workspace",
  doku: "https://belegt.store/firmenpostfaecher.html#firmenpostfaecher-google",
  hinweis: m.company_google_untested,
  einleitung: m.company_google_lede,
  dokuText: m.company_google_docs,
  felder: () => [
    { name: "schluessel", label: m.company_google_key(), hilfe: m.company_google_key_help(), type: "file" },
    { name: "admin", label: m.company_google_admin(), hilfe: m.company_google_admin_help(), type: "email" },
    { name: "postfach", label: m.company_mail_probe(), hilfe: m.company_google_probe_help(), type: "email" },
  ],
  probleme: () => ({
    app: {
      titel: m.company_google_err_app_title(),
      tun: m.company_google_err_app_do(),
      feld: null,
      knopf: m.offline_retry(),
    },
    verzeichnis: {
      titel: m.company_mail_err_verzeichnis_title(),
      tun: m.company_google_err_verzeichnis_do(),
      feld: "admin",
      knopf: m.company_google_err_admin_action(),
    },
    postfach: {
      titel: m.company_mail_err_postfach_title(),
      tun: m.company_google_err_postfach_do(),
      feld: "postfach",
      knopf: m.company_mail_err_postfach_action(),
    },
  }),
  andereFirma: (mandant) => ({
    titel: m.company_google_err_domain_title(),
    tun: m.company_google_err_domain_do({ mandant }),
    feld: "admin",
    knopf: m.company_google_err_admin_action(),
  }),
  stand: m.company_google_state,
  alleOrdner: m.company_google_all,
  alleOrdnerHilfe: m.company_google_all_help,
  einzelne: m.company_google_some,
  einzelneHilfe: m.company_google_some_help,
  entfernen: m.company_google_remove_text,
};

export const COMPANY_TEXTS: Record<CompanyProvider, ProviderTexts> = { microsoft, google };
