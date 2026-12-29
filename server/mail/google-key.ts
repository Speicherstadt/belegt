import { z } from "zod";
import { CompanyAccessError } from "./company-access-error.ts";
import { OAUTH_ZEIT_MS, type OAuthFetch } from "./oauth.ts";

/*
 * Anmeldung mit dem Dienstkonto einer Firma bei Google (OAuth 2.0 für Server, JWT nach RFC 7523). Die domainweite
 * Delegierung lässt es für ein Konto der Firma (sub) handeln, nur in den Bereichen, die die Admin-Konsole nennt
 * (https://developers.google.com/identity/protocols/oauth2/service-account).
 */

export const DIRECTORY_SCOPE = "https://www.googleapis.com/auth/admin.directory.user.readonly";
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
/** Fest: Die token_uri der Schlüsseldatei könnte das signierte JWT sonstwohin schicken */
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** Was vom Zugang verschlüsselt in der Datenbank liegt, als JSON */
const GoogleSecret = z.object({
  clientEmail: z.string(),
  privateKey: z.string(),
  /** Konto, mit dem Belegt die Nutzerliste liest */
  admin: z.string(),
});
type GoogleSecret = z.infer<typeof GoogleSecret>;
export const googleSecret = (geheimnis: string) => GoogleSecret.parse(JSON.parse(geheimnis));

const KeyFile = z.object({
  type: z.literal("service_account"),
  client_email: z.email(),
  client_id: z.string().regex(/^\d{5,40}$/),
  private_key: z.string().max(10_000),
});

const importKey = (pem: string) =>
  crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(pem.replace(/-----[A-Z ]+-----/g, ""), "base64"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

/** Liest die Schlüsseldatei; null, wenn es keine ist. Nie ein Fehler mit Text daraus */
async function parseKeyFile(text: string): Promise<z.infer<typeof KeyFile> | null> {
  try {
    const datei = KeyFile.parse(JSON.parse(text));
    await importKey(datei.private_key);
    return datei;
  } catch {
    return null;
  }
}

export const GoogleAccessInput = z
  .object({
    /** Inhalt der Schlüsseldatei (JSON) */
    schluessel: z.string().max(20_000),
    admin: z.email().max(320).toLowerCase(),
    /** Daran prüft Belegt vor dem Speichern, ob es Postfächer lesen darf */
    postfach: z.email().max(320),
  })
  .transform(async ({ schluessel, admin, postfach }, ctx) => {
    const datei = await parseKeyFile(schluessel);
    if (!datei) {
      ctx.addIssue({
        code: "custom",
        path: ["schluessel"],
        message: "Das ist keine Schlüsseldatei eines Dienstkontos",
      });
      return z.NEVER;
    }
    const geheimnis: GoogleSecret = { clientEmail: datei.client_email, privateKey: datei.private_key, admin };
    return {
      mandant: admin.split("@")[1]!,
      clientId: datei.client_id,
      geheimnis: JSON.stringify(geheimnis),
      postfach,
    };
  });

/** Was hinter einem Fehlercode steckt; die Beschreibung von Google nennt Konten und bleibt draußen */
function tokenError(code: string, beschreibung: string, scope: string): string {
  if (code === "unauthorized_client" || code === "access_denied")
    return `Die domainweite Delegierung fehlt oder gilt noch nicht für den Bereich ${scope}`;
  if (/timeframe|short-lived|\biat\b|\bexp\b/i.test(beschreibung))
    return "Google lehnt den Zeitraum der Anmeldung ab; prüfe die Uhr des Servers";
  if (/signature|\bkey\b/i.test(beschreibung))
    return "Google nimmt den Schlüssel des Dienstkontos nicht an; er ist gelöscht oder gesperrt";
  if (/email|user id|account/i.test(beschreibung)) return "Google kennt das Konto nicht, oder es ist gesperrt";
  // Google unterscheidet bei invalid_grant nicht immer; eine falsche Uhr ist sonst schwer zu finden
  if (code === "invalid_grant")
    return "Google lehnt die Anmeldung ab (invalid_grant); prüfe die Uhr des Servers, den Schlüssel und das Konto";
  return `Die Anmeldung bei Google ist gescheitert (${/^[a-z_]{1,40}$/.test(code) ? code : "ohne Code"})`;
}

interface TokenAnswer {
  access_token?: string;
  expires_in?: number;
  error?: unknown;
  error_description?: unknown;
}

/** Access-Token für ein Konto der Firma und wann ein neues fällig ist */
export async function googleToken(
  { clientEmail, privateKey }: Pick<GoogleSecret, "clientEmail" | "privateKey">,
  konto: string,
  scope: string,
  abfragen: OAuthFetch = fetch,
): Promise<{ wert: string; bis: number }> {
  const jetzt = Math.floor(Date.now() / 1000);
  const inhalt = [
    { alg: "RS256", typ: "JWT" },
    { iss: clientEmail, sub: konto, scope, aud: TOKEN_ENDPOINT, iat: jetzt, exp: jetzt + 600 },
  ]
    .map((teil) => Buffer.from(JSON.stringify(teil)).toString("base64url"))
    .join(".");
  const signatur = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await importKey(privateKey), Buffer.from(inhalt));
  const res = await abfragen(TOKEN_ENDPOINT, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(OAUTH_ZEIT_MS),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${inhalt}.${Buffer.from(signatur).toString("base64url")}`,
    }).toString(),
  });
  if (res.status >= 500) throw new Error(`Google: Antwort ${res.status}`);
  const t = (await res.json().catch(() => ({}))) as TokenAnswer;
  if (!res.ok || !t.access_token)
    throw new CompanyAccessError(tokenError(String(t.error ?? ""), String(t.error_description ?? ""), scope));
  // Fünf Minuten vor dem Ablauf ein neues
  return { wert: t.access_token, bis: Date.now() + ((t.expires_in ?? 3600) - 300) * 1000 };
}

/** Grund aus einer Fehlerantwort der Google-APIs, nur der Code: Die Meldung kann Konten nennen */
export async function googleReason(res: Response): Promise<string> {
  const antwort = (await res.json().catch(() => null)) as { error?: { errors?: { reason?: unknown }[] } } | null;
  const grund = String(antwort?.error?.errors?.[0]?.reason ?? "");
  return /^\w{1,60}$/.test(grund) ? grund : "ohne Grund";
}
