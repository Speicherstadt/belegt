import { createHash, randomBytes } from "node:crypto";
import { decrypt, encrypt } from "../crypto.ts";
import type { Env } from "../env.ts";

/**
 * IMAP mit OAuth 2.0 für Microsoft 365 und Google (XOAUTH2): Die App registriert der Betreiber beim Anbieter und gibt
 * Client-ID und -Geheimnis als Umgebungsvariablen. Belegt speichert je Postfach nur das Refresh-Token, verschlüsselt,
 * und holt vor jedem Abruf ein Access-Token. Anmeldung mit Authorization Code und PKCE (RFC 7636).
 */

export const OAUTH_PROVIDERS = ["microsoft", "google"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export interface OAuthProviderConfig {
  clientId: string;
  clientSecret: string;
  /** Microsoft: Mandant (common, organizations oder die ID) */
  tenant?: string;
}
export type OAuthConfig = Partial<Record<OAuthProvider, OAuthProviderConfig>>;

export const oauthConfigFromEnv = (env: Env): OAuthConfig => ({
  ...(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET
    ? {
        microsoft: {
          clientId: env.MICROSOFT_CLIENT_ID,
          clientSecret: env.MICROSOFT_CLIENT_SECRET,
          tenant: env.MICROSOFT_TENANT ?? "common",
        },
      }
    : {}),
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
    : {}),
});

/** Endpunkte, Scopes und IMAP-Server; Microsoft: Entra ID v2, Google: OAuth 2.0 für Gmail IMAP */
export function providerEndpoints(provider: OAuthProvider, k: OAuthProviderConfig) {
  if (provider === "microsoft") {
    const baseUrl = `https://login.microsoftonline.com/${encodeURIComponent(k.tenant ?? "common")}/oauth2/v2.0`;
    return {
      authorize: `${baseUrl}/authorize`,
      token: `${baseUrl}/token`,
      scope: "openid email offline_access https://outlook.office.com/IMAP.AccessAsUser.All",
      extra: {} as Record<string, string>,
      host: "outlook.office365.com",
    };
  }
  return {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "openid email https://mail.google.com/",
    // Ohne offline und consent gibt Google beim zweiten Verbinden kein Refresh-Token mehr
    extra: { access_type: "offline", prompt: "consent" } as Record<string, string>,
    host: "imap.gmail.com",
  };
}

export type OAuthFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Was zwischen Start und Rückkehr im verschlüsselten Cookie liegt */
export interface OAuthCookieFlow {
  anbieter: OAuthProvider;
  state: string;
  verifier: string;
  name: string;
  ordner: string;
  bis: number;
}

const b64url = (b: Buffer) => b.toString("base64url");

export function startMailboxOAuth(
  provider: OAuthProvider,
  k: OAuthProviderConfig,
  redirectUri: string,
  key: Buffer,
  { name, ordner: folder }: { name: string; ordner: string },
) {
  const e = providerEndpoints(provider, k);
  const flow: OAuthCookieFlow = {
    anbieter: provider,
    state: b64url(randomBytes(24)),
    verifier: b64url(randomBytes(48)),
    name,
    ordner: folder,
    bis: Date.now() + 10 * 60_000,
  };
  const url = new URL(e.authorize);
  url.search = new URLSearchParams({
    client_id: k.clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: e.scope,
    state: flow.state,
    code_challenge: b64url(createHash("sha256").update(flow.verifier).digest()),
    code_challenge_method: "S256",
    ...e.extra,
  }).toString();
  return { url: url.toString(), cookie: b64url(encrypt(key, Buffer.from(JSON.stringify(flow)))) };
}

/** Der Vorgang aus dem Cookie, wenn er echt, nicht abgelaufen und zu diesem state ist */
export function readMailboxOAuthCookie(
  cookie: string | undefined,
  state: string | undefined,
  key: Buffer,
): OAuthCookieFlow | null {
  if (!cookie || !state) return null;
  try {
    const v = JSON.parse(decrypt(key, Buffer.from(cookie, "base64url")).toString()) as OAuthCookieFlow;
    return v.state === state && v.bis > Date.now() && OAUTH_PROVIDERS.includes(v.anbieter) ? v : null;
  } catch {
    return null;
  }
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

/** Danach gilt eine Anfrage an den Anbieter als gescheitert; der Worker ruft Postfächer nacheinander ab */
export const OAUTH_ZEIT_MS = 30_000;

async function requestTokens(
  provider: OAuthProvider,
  k: OAuthProviderConfig,
  fields: Record<string, string>,
  fetchRequest: OAuthFetch,
) {
  const res = await fetchRequest(providerEndpoints(provider, k).token, {
    method: "POST",
    signal: AbortSignal.timeout(OAUTH_ZEIT_MS),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: k.clientId, client_secret: k.clientSecret, ...fields }).toString(),
  });
  const t = (await res.json().catch(() => ({}))) as TokenResponse;
  // Nur der Fehlercode, nie die Beschreibung im Ganzen: sie kann Kennungen des Mandanten enthalten
  if (!res.ok || t.error || !t.access_token) throw new Error(`OAuth: ${t.error ?? `Antwort ${res.status}`}`);
  return t;
}

/** Tauscht den Code gegen Tokens; die Adresse kommt aus dem ID-Token, das direkt vom Anbieter kommt */
export async function exchangeAuthorizationCode(
  v: OAuthCookieFlow,
  k: OAuthProviderConfig,
  code: string,
  redirectUri: string,
  fetchRequest: OAuthFetch = fetch,
): Promise<{ email: string; refreshToken: string }> {
  const t = await requestTokens(
    v.anbieter,
    k,
    { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: v.verifier },
    fetchRequest,
  );
  if (!t.refresh_token) throw new Error("OAuth: kein Refresh-Token erhalten");
  const claims = JSON.parse(Buffer.from(t.id_token?.split(".")[1] ?? "", "base64url").toString() || "{}") as {
    email?: string;
    preferred_username?: string;
  };
  const email = claims.email ?? claims.preferred_username;
  if (!email) throw new Error("OAuth: keine Adresse im ID-Token");
  return { email, refreshToken: t.refresh_token };
}

/** Access-Token für einen Abruf; gibt der Anbieter ein neues Refresh-Token (Microsoft rotiert), kommt es mit */
export async function refreshAccessToken(
  provider: OAuthProvider,
  k: OAuthProviderConfig,
  refreshToken: string,
  fetchRequest: OAuthFetch = fetch,
): Promise<{ accessToken: string; refreshToken: string | null }> {
  const t = await requestTokens(
    provider,
    k,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    fetchRequest,
  );
  return {
    accessToken: t.access_token!,
    refreshToken: t.refresh_token && t.refresh_token !== refreshToken ? t.refresh_token : null,
  };
}

/**
 * Access-Token der App selbst, ohne Anmeldung einer Person (Client Credentials, RFC 6749 4.4): für die Postfächer einer
 * ganzen Firma (company-access.ts). Ein Refresh-Token gibt es dabei nicht.
 */
export async function appToken(
  provider: OAuthProvider,
  k: OAuthProviderConfig,
  scope: string,
  fetchRequest: OAuthFetch = fetch,
): Promise<string> {
  return (await requestTokens(provider, k, { grant_type: "client_credentials", scope }, fetchRequest)).access_token!;
}
