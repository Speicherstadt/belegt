import { CompanyAccessError } from "./company-access-error.ts";
import { DIRECTORY_SCOPE, googleReason, googleSecret, googleToken } from "./google-key.ts";
import type { DirectoryMailbox } from "./microsoft-directory.ts";
import { OAUTH_ZEIT_MS, type OAuthFetch } from "./oauth.ts";

/*
 * Die Konten einer Firma aus Google Workspace (Directory API, users.list), auch gesperrte: Ihr Postfach gibt es weiter.
 * Nur Kennung, Name und Adresse, nie Mails; die holt gmail.ts.
 */

const USERS = "https://admin.googleapis.com/admin/directory/v1/users";
/** Höchstens so viele Seiten zu 500 Konten; darüber läuft etwas im Kreis */
const MAX_PAGES = 200;

interface UsersPage {
  users?: { id?: string; primaryEmail?: string; name?: { fullName?: string } }[];
  nextPageToken?: string;
}

async function loadPage(token: string, pageToken: string, abfragen: OAuthFetch): Promise<UsersPage> {
  const felder = new URLSearchParams({
    customer: "my_customer",
    maxResults: "500",
    orderBy: "email",
    fields: "nextPageToken,users(id,primaryEmail,name/fullName)",
    ...(pageToken ? { pageToken } : {}),
  });
  const res = await abfragen(`${USERS}?${felder}`, {
    redirect: "error",
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    signal: AbortSignal.timeout(OAUTH_ZEIT_MS),
  });
  if (res.ok) return (await res.json()) as UsersPage;
  const grund = await googleReason(res);
  if (grund === "accessNotConfigured")
    throw new CompanyAccessError("Die Admin SDK API ist im Google-Cloud-Projekt des Dienstkontos nicht aktiviert");
  if (res.status === 403)
    throw new CompanyAccessError("Das Konto für die Liste darf in der Admin-Konsole keine Nutzer lesen");
  throw new Error(`Google Directory: Antwort ${res.status} (${grund})`);
}

/** Alle Konten, entweder die ganze Liste oder ein Fehler: Eine halbe sähe aus, als wären Postfächer verschwunden */
export async function listGoogleMailboxes(token: string, abfragen: OAuthFetch = fetch): Promise<DirectoryMailbox[]> {
  const collect = async (pageToken: string, rest: number): Promise<NonNullable<UsersPage["users"]>> => {
    if (rest === 0) throw new Error("Google Directory: zu viele Seiten");
    const { users = [], nextPageToken } = await loadPage(token, pageToken, abfragen);
    return nextPageToken ? [...users, ...(await collect(nextPageToken, rest - 1))] : users;
  };
  const konten = (await collect("", MAX_PAGES)).flatMap((k) =>
    k.id && k.primaryEmail
      ? [{ externeId: k.id, adresse: k.primaryEmail, name: k.name?.fullName || k.primaryEmail }]
      : [],
  );
  if (!konten.length) throw new Error("Google Directory: keine Postfächer in der Liste");
  return [...new Map(konten.map((k) => [k.externeId, k])).values()];
}

export async function directoryToken(geheimnis: string, abfragen?: OAuthFetch): Promise<string> {
  const zugang = googleSecret(geheimnis);
  return (await googleToken(zugang, zugang.admin, DIRECTORY_SCOPE, abfragen)).wert;
}
