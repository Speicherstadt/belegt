import { OAUTH_ZEIT_MS, type OAuthFetch } from "./oauth.ts";

/*
 * Die Konten eines Mandanten aus Microsoft Graph (GET /users, Anwendungsberechtigung User.Read.All). Nur Name und
 * Adresse, nie Mails: Die holt Belegt wie bei jedem anderen Postfach per IMAP (polling.ts).
 */

export interface DirectoryMailbox {
  /** Objekt-ID in Entra ID; bleibt, wenn sich Name oder Adresse ändern */
  externeId: string;
  adresse: string;
  name: string;
}

interface GraphPage {
  value?: { id?: string; displayName?: string | null; mail?: string | null; userPrincipalName?: string | null }[];
  "@odata.nextLink"?: string;
  error?: { code?: string };
}

const GRAPH = "https://graph.microsoft.com";
export const GRAPH_SCOPE = `${GRAPH}/.default`;
const FIRST_PAGE = `${GRAPH}/v1.0/users?$select=id,displayName,mail,userPrincipalName&$top=999`;
/** Höchstens so viele Seiten zu 999 Konten; darüber läuft etwas im Kreis */
const MAX_PAGES = 100;

async function loadPage(url: string, token: string, abfragen: OAuthFetch): Promise<GraphPage> {
  const res = await abfragen(url, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    signal: AbortSignal.timeout(OAUTH_ZEIT_MS),
  });
  const seite = (await res.json().catch(() => ({}))) as GraphPage;
  // Nur der Code, nie die Beschreibung: sie kann Kennungen des Mandanten enthalten
  if (!res.ok || !Array.isArray(seite.value))
    throw new Error(`Microsoft Graph: ${seite.error?.code ?? `Antwort ${res.status}`}`);
  return seite;
}

/**
 * Alle Konten mit Mailadresse, ohne Gäste (deren Postfach liegt woanders). Entweder die ganze Liste oder ein Fehler: Eine
 * halbe oder leere sähe aus, als wären Postfächer verschwunden.
 */
export async function listMicrosoftMailboxes(token: string, abfragen: OAuthFetch = fetch): Promise<DirectoryMailbox[]> {
  const collect = async (url: string, rest: number): Promise<NonNullable<GraphPage["value"]>> => {
    // Das Token geht nur an Graph, wohin auch immer die Antwort weist
    if (new URL(url).origin !== GRAPH || rest === 0) throw new Error("Microsoft Graph: ungültige Folgeseite");
    const seite = await loadPage(url, token, abfragen);
    const weiter = seite["@odata.nextLink"];
    return weiter ? [...seite.value!, ...(await collect(weiter, rest - 1))] : seite.value!;
  };
  const konten = (await collect(FIRST_PAGE, MAX_PAGES)).flatMap((k) =>
    k.id && k.mail && !k.userPrincipalName?.includes("#EXT#")
      ? [{ externeId: k.id, adresse: k.mail, name: k.displayName || k.mail }]
      : [],
  );
  if (!konten.length) throw new Error("Microsoft Graph: keine Postfächer in der Liste");
  return [...new Map(konten.map((k) => [k.externeId, k])).values()];
}
