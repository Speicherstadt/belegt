import type { OAuthFetch } from "./oauth.ts";
import type { OpenImapMailbox } from "./polling.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

/*
 * Nachgebautes Microsoft 365 für Tests der Firmenpostfächer: Token-Endpunkt von Entra ID (Client Credentials, je Dienst
 * ein eigenes Token), die Liste der Benutzer aus Microsoft Graph mit Seiten und Exchange per IMAP. Exchange lässt die
 * App nur in Postfächer, die der Admin freigegeben hat (Add-MailboxPermission).
 */

export const TEST_APP = {
  mandant: "firma.example",
  clientId: "11111111-2222-4333-8444-555555555555",
  geheimnis: "app-geheimnis~1",
};

export interface TestUser {
  id: string;
  displayName: string;
  mail: string | null;
  userPrincipalName: string;
}
export const testUser = (
  kurz: string,
  displayName = kurz,
  mail: string | null = `${kurz}@firma.example`,
): TestUser => ({
  id: `id-${kurz}`,
  displayName,
  mail,
  userPrincipalName: `${kurz}@firma.example`,
});

const GRAPH_TOKEN = "token-graph-geheim";
const IMAP_TOKEN = "token-imap-geheim";

export function testMicrosoft(users: TestUser[]) {
  const post = createTestMailboxes();
  const stand = {
    users,
    /** Adressen, in die Exchange die App lässt */
    freigegeben: new Set<string>(),
    geheimnis: TEST_APP.geheimnis,
    /** Fehlende Zustimmung zu User.Read.All */
    listeGesperrt: false,
    seite: 2,
    anfragen: [] as string[],
  };

  const token = (felder: URLSearchParams) => {
    if (felder.get("client_secret") !== stand.geheimnis)
      return Response.json({ error: "invalid_client", error_description: "AADSTS7000215" }, { status: 401 });
    const scope = felder.get("scope");
    if (felder.get("grant_type") !== "client_credentials" || !scope?.endsWith("/.default"))
      return Response.json({ error: "invalid_scope" }, { status: 400 });
    return Response.json({ access_token: scope.startsWith("https://graph.microsoft.com/") ? GRAPH_TOKEN : IMAP_TOKEN });
  };

  const liste = (url: URL, init: RequestInit) => {
    if (new Headers(init.headers).get("authorization") !== `Bearer ${GRAPH_TOKEN}`)
      return Response.json({ error: { code: "InvalidAuthenticationToken" } }, { status: 401 });
    if (stand.listeGesperrt) return Response.json({ error: { code: "Authorization_RequestDenied" } }, { status: 403 });
    const ab = Number(url.searchParams.get("$skiptoken") ?? 0);
    const weiter = ab + stand.seite < stand.users.length;
    return Response.json({
      value: stand.users.slice(ab, ab + stand.seite),
      ...(weiter ? { "@odata.nextLink": `https://graph.microsoft.com/v1.0/users?$skiptoken=${ab + stand.seite}` } : {}),
    });
  };

  const abfragen: OAuthFetch = async (adresse, init) => {
    stand.anfragen.push(adresse);
    const url = new URL(adresse);
    if (url.host === "login.microsoftonline.com") return token(new URLSearchParams(String(init.body)));
    if (url.host === "graph.microsoft.com") return liste(url, init);
    throw new Error(`Unerwartete Anfrage an ${url.host}`);
  };

  const oeffnen: OpenImapMailbox = async (zugang) => {
    if (zugang.accessToken !== IMAP_TOKEN || !stand.freigegeben.has(zugang.username))
      throw Object.assign(new Error("Command failed"), {
        authenticationFailed: true,
        responseText: `AUTHENTICATE failed ${zugang.accessToken}`,
      });
    return post.openMailbox(zugang);
  };

  /** Legt ein Postfach mit INBOX und „Gesendete Elemente“ an und gibt es für die App frei */
  const postfach = (adresse: string, { freigeben = true, gesendet = "Gesendete Elemente" } = {}) => {
    const konto = post.getAccount(adresse);
    if (gesendet) konto.folders.set(gesendet, post.createFolder());
    if (freigeben) stand.freigegeben.add(adresse);
    return konto;
  };

  return { stand, abfragen, oeffnen, postfach, einliefern: post.deliver, rawEmail };
}
