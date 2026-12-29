import { z } from "zod";
import type { CompanyAccess, CompanyAccessCheckReason } from "../../shared/api/operations.ts";
import type { mailboxSourcesTable } from "../db/schema.ts";
import { checkImapMailbox, classifyMailboxError, REASON_MESSAGES, sanitizeMailboxError } from "./check-connection.ts";
import { checkGmail, GMAIL_SERVER } from "./gmail.ts";
import { directoryToken, listGoogleMailboxes } from "./google-directory.ts";
import { GoogleAccessInput } from "./google-key.ts";
import { type DirectoryMailbox, GRAPH_SCOPE, listMicrosoftMailboxes } from "./microsoft-directory.ts";
import { appToken, type OAuthFetch, type OAuthProviderConfig } from "./oauth.ts";
import type { Folder, MailboxConnection, OpenImapMailbox } from "./polling.ts";

/*
 * Was sich bei Firmenpostfächern je Anbieter unterscheidet: Angaben, Prüfung, Liste und Öffnen eines Postfachs. Alles
 * andere (Speichern, Abgleich, Anbinden, Entfernen) ist gleich (company-access.ts, company-mailboxes.ts).
 *
 * Microsoft 365: Die App meldet sich mit eigenem Geheimnis an, die Liste kommt aus Microsoft Graph, die Mails per IMAP
 * mit IMAP.AccessAsApp. In welche Postfächer Exchange die App lässt, bestimmt der Admin je Postfach
 * (Add-MailboxPermission).
 *
 * Google Workspace: ein Dienstkonto mit domainweiter Delegierung (google-key.ts), die Liste aus der Directory API, die
 * Mails aus der Gmail API (gmail.ts), beides nur mit Leserechten.
 */

export type CompanyProvider = CompanyAccess["anbieter"];

/** Geprüfte Angaben eines neuen Zugangs; geheimnis landet verschlüsselt in der Datenbank */
export interface AccessDraft {
  mandant: string;
  clientId: string;
  geheimnis: string;
  postfach: string;
}

export interface CheckOptions {
  oeffnen: OpenImapMailbox;
  abfragen?: OAuthFetch;
  zeitMs?: number;
}

const CHECK_MESSAGES: Record<CompanyAccessCheckReason, string> = {
  app: "Die Anmeldung beim Anbieter ist fehlgeschlagen",
  verzeichnis: "Belegt darf die Liste der Postfächer nicht lesen",
  postfach: "Belegt kann das Postfach zum Prüfen nicht öffnen",
};
export type CheckFailure = { fehler: string; grund: CompanyAccessCheckReason; details: string };

class CheckError extends Error {
  constructor(readonly befund: CheckFailure) {
    super(befund.fehler);
  }
}

/** Führt einen Schritt der Prüfung aus; was er wirft, wird zum Befund ohne Geheimnisse */
async function step<T>(grund: CompanyAccessCheckReason, geheim: string[], tun: () => Promise<T>): Promise<T> {
  try {
    return await tun();
  } catch (err) {
    const art = classifyMailboxError(err);
    const details = art === "unbekannt" || art === "ordner" ? sanitizeMailboxError(err, geheim) : REASON_MESSAGES[art];
    throw new CheckError({ fehler: CHECK_MESSAGES[grund], grund, details });
  }
}

interface ProviderSteps {
  /** Wie der Anbieter in Meldungen heißt */
  name: string;
  /** Wie die Firma dort heißt */
  mandant: string;
  eingabe: z.ZodType<AccessDraft>;
  /** Felder einer Quelle, die ein Postfach dieses Anbieters abruft */
  quelle: Pick<typeof mailboxSourcesTable.$inferSelect, "host" | "port" | "tls" | "art" | "oauth">;
  liste(app: OAuthProviderConfig, abfragen?: OAuthFetch): Promise<DirectoryMailbox[]>;
  /** Prüft der Reihe nach Anmeldung, Liste und das genannte Postfach; wirft CheckError, schreibt nichts */
  pruefen(app: OAuthProviderConfig, postfach: string, optionen: CheckOptions): Promise<DirectoryMailbox[]>;
  /** Öffnet ein Postfach und nennt seine Ordner; merkt sich in geheimnisse, was in keiner Meldung stehen darf */
  ordner(app: OAuthProviderConfig, adresse: string, optionen: CheckOptions, geheimnisse: string[]): Promise<Folder[]>;
}

const IMAP_SCOPE = "https://outlook.office365.com/.default";
export const microsoftMailToken = (app: OAuthProviderConfig, abfragen?: OAuthFetch) =>
  appToken("microsoft", app, IMAP_SCOPE, abfragen);
const MICROSOFT_SERVER = { host: "outlook.office365.com", port: 993, tls: true };
const microsoftLogin = (adresse: string, accessToken: string): MailboxConnection => ({
  ...MICROSOFT_SERVER,
  username: adresse,
  password: "",
  folder: "INBOX",
  accessToken,
});

const TENANT = /^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|[a-z0-9-]+(\.[a-z0-9-]+)+)$/;
const MicrosoftAccessInput = z.object({
  /**
   * ID oder Domain eines Mandanten; „common“ gibt es ohne Anmeldung einer Person nicht. Immer klein, damit dieselbe ID in
   * anderer Schreibweise nicht als anderer Mandant gilt
   */
  mandant: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(TENANT, { message: "ID oder Domain des Mandanten, etwa firma.onmicrosoft.com" }),
  clientId: z.guid({ message: "Die Anwendungs-ID ist eine Kennung wie 00000000-0000-0000-0000-000000000000" }),
  geheimnis: z.string().trim().min(1).max(1000),
  /** Daran prüft Belegt vor dem Speichern, ob die App Postfächer öffnen darf */
  postfach: z.email(),
});

const microsoft: ProviderSteps = {
  name: "Microsoft 365",
  mandant: "Mandant",
  eingabe: MicrosoftAccessInput,
  quelle: { ...MICROSOFT_SERVER, art: "imap", oauth: "microsoft" },
  liste: async (app, abfragen) =>
    listMicrosoftMailboxes(await appToken("microsoft", app, GRAPH_SCOPE, abfragen), abfragen),
  async pruefen(app, postfach, { oeffnen, abfragen, zeitMs }) {
    const geheim = [app.clientSecret];
    const graph = await step("app", geheim, () => appToken("microsoft", app, GRAPH_SCOPE, abfragen));
    const liste = await step("verzeichnis", [...geheim, graph], () => listMicrosoftMailboxes(graph, abfragen));
    const imap = await step("app", geheim, () => microsoftMailToken(app, abfragen));
    await step("postfach", [...geheim, imap], () => checkImapMailbox(microsoftLogin(postfach, imap), oeffnen, zeitMs));
    return liste;
  },
  async ordner(app, adresse, { oeffnen, abfragen, zeitMs }, geheimnisse) {
    const token = await microsoftMailToken(app, abfragen);
    geheimnisse.push(token);
    return checkImapMailbox(microsoftLogin(adresse, token), oeffnen, zeitMs);
  },
};

const google: ProviderSteps = {
  name: "Google Workspace",
  mandant: "Domain",
  eingabe: GoogleAccessInput,
  quelle: { ...GMAIL_SERVER, art: "gmail", oauth: "google" },
  liste: async (app, abfragen) => listGoogleMailboxes(await directoryToken(app.clientSecret, abfragen), abfragen),
  async pruefen(app, postfach, { abfragen }) {
    const geheim = [app.clientSecret];
    const token = await step("app", geheim, () => directoryToken(app.clientSecret, abfragen));
    const liste = await step("verzeichnis", [...geheim, token], () => listGoogleMailboxes(token, abfragen));
    await step("postfach", geheim, () => checkGmail(app.clientSecret, postfach, abfragen));
    return liste;
  },
  // Gmail kennt Labels statt Ordner; diese beiden hat jedes Postfach
  async ordner(app, adresse, { abfragen }) {
    await checkGmail(app.clientSecret, adresse, abfragen);
    return [
      { id: "INBOX", pfad: "INBOX", papierkorb: false },
      { id: "SENT", pfad: "SENT", papierkorb: false, gesendet: true },
    ];
  },
};

export const COMPANY_PROVIDERS: Record<CompanyProvider, ProviderSteps> = { microsoft, google };

/** Prüft neue Angaben; schreibt nichts */
export async function checkAccess(
  anbieter: CompanyProvider,
  app: OAuthProviderConfig,
  postfach: string,
  optionen: CheckOptions,
): Promise<DirectoryMailbox[] | CheckFailure> {
  try {
    return await COMPANY_PROVIDERS[anbieter].pruefen(app, postfach, optionen);
  } catch (err) {
    if (err instanceof CheckError) return err.befund;
    throw err;
  }
}
