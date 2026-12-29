import { generateKeyPairSync, verify } from "node:crypto";
import type { OAuthFetch } from "./oauth.ts";
import { rawEmail } from "./test-mailboxes.ts";

/*
 * Nachgebautes Google Workspace für Tests der Firmenpostfächer: Token-Endpunkt mit domainweiter Delegierung (Signatur,
 * Bereich und Konto geprüft), die Nutzerliste der Directory API mit Seiten und Postfächer der Gmail API mit Labels und
 * Verlauf (history). Jede andere Adresse ist ein Fehler, auch die token_uri in der Schlüsseldatei.
 */

export const TEST_ADMIN = "admin@firma.example";
const CLIENT_ID = "101234567890123456789";
const CLIENT_EMAIL = "belegt@belegt-test.iam.gserviceaccount.com";
const DIRECTORY = "https://www.googleapis.com/auth/admin.directory.user.readonly";
const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

const paar = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
/** Ein Stück aus dem privaten Schlüssel; darf nirgends auftauchen */
export const KEY_SNIPPET = paar.privateKey.split("\n")[3]!;

/** Schlüsseldatei des Dienstkontos, wie Google Cloud sie ausgibt, mit einer token_uri, der niemand folgen darf */
export const testKeyFile = (mehr: object = {}) =>
  JSON.stringify({
    type: "service_account",
    project_id: "belegt-test",
    private_key_id: "schluessel-1",
    private_key: paar.privateKey,
    client_email: CLIENT_EMAIL,
    client_id: CLIENT_ID,
    token_uri: "https://angreifer.example/token",
    ...mehr,
  });

export interface TestGoogleUser {
  id: string;
  primaryEmail: string;
  name: { fullName: string };
}
export const testGoogleUser = (kurz: string, fullName = kurz): TestGoogleUser => ({
  id: `gid-${kurz}`,
  primaryEmail: `${kurz}@firma.example`,
  name: { fullName },
});

type HistoryChange = { art: "messagesAdded" | "labelsAdded" | "labelsRemoved"; id: string; labelIds: string[] };
interface TestGmail {
  mails: Map<string, { roh: Uint8Array; labels: Set<string> }>;
  verlauf: Map<number, HistoryChange>;
  /** Älteste Kennung, ab der Google den Verlauf noch kennt */
  abVerlauf: number;
}

const fehler = (status: number, reason: string) =>
  Response.json(
    { error: { code: status, message: `Klartext von Google mit ${TEST_ADMIN}`, errors: [{ reason }] } },
    { status },
  );

function testMailboxes(stand: { seite: number }) {
  const postfaecher = new Map<string, TestGmail>();
  const zaehler = { id: 0x18f0000000000000n, verlauf: 100 };
  const merken = (p: TestGmail, aenderung: HistoryChange) => p.verlauf.set(++zaehler.verlauf, aenderung);

  /** Legt eine Mail mit Labels in ein Postfach und gibt ihre Kennung zurück */
  const einliefern = (adresse: string, roh: Uint8Array, labels = ["INBOX", "UNREAD"]) => {
    const p = postfaecher.get(adresse)!;
    const id = (++zaehler.id).toString(16);
    p.mails.set(id, { roh, labels: new Set(labels) });
    merken(p, { art: "messagesAdded", id, labelIds: labels });
    return id;
  };
  const umlabeln = (adresse: string, id: string, { dazu = [], weg = [] }: { dazu?: string[]; weg?: string[] }) => {
    const p = postfaecher.get(adresse)!;
    const { labels } = p.mails.get(id)!;
    for (const l of dazu) labels.add(l);
    for (const l of weg) labels.delete(l);
    if (dazu.length) merken(p, { art: "labelsAdded", id, labelIds: dazu });
    if (weg.length) merken(p, { art: "labelsRemoved", id, labelIds: weg });
  };

  const seite = <T>(alle: T[], url: URL) => {
    const ab = Number(url.searchParams.get("pageToken") ?? 0);
    const weiter = ab + stand.seite < alle.length;
    return { teil: alle.slice(ab, ab + stand.seite), ...(weiter ? { nextPageToken: String(ab + stand.seite) } : {}) };
  };

  const antworten = (p: TestGmail, url: URL) => {
    const [bereich, id] = url.pathname.replace("/gmail/v1/users/me/", "").split("/");
    if (bereich === "profile") return Response.json({ historyId: String(zaehler.verlauf) });
    if (bereich === "history") {
      const seit = Number(url.searchParams.get("startHistoryId"));
      if (seit < p.abVerlauf) return fehler(404, "notFound");
      const { teil, ...weiter } = seite(
        [...p.verlauf].filter(([n]) => n > seit),
        url,
      );
      const history = teil.map(([n, { art, id: mail, labelIds }]) => ({
        id: String(n),
        messages: [{ id: mail, threadId: mail }],
        [art]: [{ message: { id: mail, threadId: mail }, ...(art === "messagesAdded" ? {} : { labelIds }) }],
      }));
      return Response.json({ ...(teil.length ? { history } : {}), historyId: String(zaehler.verlauf), ...weiter });
    }
    if (id) {
      const mail = p.mails.get(id);
      if (!mail) return fehler(404, "notFound");
      const kopf = { id, threadId: id, labelIds: [...mail.labels] };
      if (url.searchParams.get("format") !== "raw") return Response.json(kopf);
      return Response.json({ ...kopf, raw: Buffer.from(mail.roh).toString("base64url") });
    }
    // Neueste zuerst, Spam und Papierkorb nur auf Wunsch, wie die Gmail API
    const label = url.searchParams.get("labelIds");
    const alle = [...p.mails]
      .filter(([, m]) => !m.labels.has("SPAM") && !m.labels.has("TRASH") && (!label || m.labels.has(label)))
      .map(([mail]) => ({ id: mail, threadId: mail }))
      .toReversed();
    const { teil, ...weiter } = seite(alle, url);
    return Response.json({ ...(teil.length ? { messages: teil } : {}), ...weiter });
  };

  /** Legt ein leeres Postfach an */
  const postfach = (adresse: string) => {
    const p: TestGmail = { mails: new Map(), verlauf: new Map(), abVerlauf: 0 };
    postfaecher.set(adresse, p);
    return p;
  };
  return { postfaecher, postfach, einliefern, umlabeln, antworten };
}

export function testGoogle(users: TestGoogleUser[], { jederSchluessel = false } = {}) {
  const stand = {
    users,
    /** In der Admin-Konsole für das Dienstkonto eingetragene Bereiche */
    bereiche: new Set([DIRECTORY, GMAIL]),
    /** Konten, die die Nutzerliste lesen dürfen */
    admins: new Set([TEST_ADMIN]),
    /** Der Schlüssel ist in Google Cloud gelöscht */
    schluesselWeg: false,
    seite: 2,
    anfragen: [] as string[],
    /** Antworten, die vor der eigentlichen kommen, etwa 429 */
    vorher: [] as Response[],
    /** Kennungen, bei denen die Rohdaten immer scheitern */
    kaputt: new Set<string>(),
  };
  const post = testMailboxes(stand);
  const tokens = new Map<string, { sub: string; scope: string }>();

  const token = (init: RequestInit) => {
    const felder = new URLSearchParams(String(init.body));
    const [kopf, inhalt, signatur] = felder.get("assertion")!.split(".") as [string, string, string];
    const { alg } = JSON.parse(Buffer.from(kopf, "base64url").toString());
    const a = JSON.parse(Buffer.from(inhalt, "base64url").toString());
    const echt = verify(
      "RSA-SHA256",
      Buffer.from(`${kopf}.${inhalt}`),
      paar.publicKey,
      Buffer.from(signatur, "base64url"),
    );
    const jetzt = Date.now() / 1000;
    const ablehnen = (error: string, error_description: string) =>
      Response.json({ error, error_description }, { status: error === "invalid_grant" ? 400 : 401 });
    if (
      felder.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer" ||
      alg !== "RS256" ||
      a.iss !== CLIENT_EMAIL ||
      a.aud !== TOKEN_ENDPOINT ||
      a.iat > jetzt + 5 ||
      a.exp <= jetzt ||
      a.exp - a.iat > 3600
    )
      return ablehnen("invalid_grant", "Invalid JWT: Token must be a short-lived token");
    if (stand.schluesselWeg || (!echt && !jederSchluessel)) return ablehnen("invalid_grant", "Invalid JWT Signature.");
    if (!stand.bereiche.has(a.scope)) return ablehnen("unauthorized_client", "Client is unauthorized to retrieve");
    if (a.sub !== TEST_ADMIN && !post.postfaecher.has(a.sub))
      return ablehnen("invalid_grant", `Invalid email or User ID ${a.sub}`);
    const wert = `token-google-geheim-${tokens.size}`;
    tokens.set(wert, { sub: a.sub, scope: a.scope });
    return Response.json({ access_token: wert, expires_in: 3599, token_type: "Bearer" });
  };

  const liste = (url: URL, sub: string) => {
    if (!stand.admins.has(sub)) return fehler(403, "forbidden");
    if (url.searchParams.get("customer") !== "my_customer") return fehler(400, "badRequest");
    const ab = Number(url.searchParams.get("pageToken") ?? 0);
    const weiter = ab + stand.seite < stand.users.length;
    return Response.json({
      users: stand.users.slice(ab, ab + stand.seite),
      ...(weiter ? { nextPageToken: String(ab + stand.seite) } : {}),
    });
  };

  const abfragen: OAuthFetch = async (adresse, init) => {
    stand.anfragen.push(adresse);
    if (init.redirect !== "error") throw new Error("Umleitungen müssen aus sein");
    if (adresse === TOKEN_ENDPOINT) return token(init);
    const url = new URL(adresse);
    const wer = tokens.get(new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "");
    if (!wer) return fehler(401, "authError");
    if (url.origin === "https://admin.googleapis.com" && wer.scope === DIRECTORY) return liste(url, wer.sub);
    if (url.origin !== "https://gmail.googleapis.com" || wer.scope !== GMAIL || (init.method ?? "GET") !== "GET")
      throw new Error(`Unerwartete Anfrage an ${url.host}`);
    const vorher = stand.vorher.shift();
    if (vorher) return vorher;
    if ([...stand.kaputt].some((id) => url.pathname.endsWith(id))) return fehler(400, "failedPrecondition");
    return post.antworten(post.postfaecher.get(wer.sub)!, url);
  };

  return { ...post, stand, tokens, abfragen, rawEmail, begrenzt: () => fehler(429, "rateLimitExceeded") };
}
