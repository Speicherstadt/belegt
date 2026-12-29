import { CompanyAccessError } from "./company-access-error.ts";
import { isEmptyMail } from "./empty-mail.ts";
import { GMAIL_SCOPE, googleReason, googleSecret, googleToken } from "./google-key.ts";
import type { Candidate } from "./mail-queue.ts";
import type { OAuthFetch } from "./oauth.ts";

/*
 * Abruf eines Firmenpostfachs über die Gmail API, denn nur dort gibt es ein reines Leserecht (gmail.readonly); IMAP
 * verlangt vollen Zugriff. Gmail hat keine Ordner, sondern Labels: Eine Mail hat genau eine Kennung, gleich wie viele
 * Labels sie trägt, und kommt deshalb genau einmal. format=raw liefert sie im Ganzen (RFC 2822). Beim ersten Abruf alle
 * Kennungen, danach nur Änderungen seit dem gemerkten Stand (history.list). Kennt Google den nicht mehr, liest Belegt
 * die Liste neu. Warteschlange und Wiederholung stehen in mail-queue.ts.
 */

export const GMAIL_SERVER = { host: "gmail.googleapis.com", port: 443, tls: true };
const BASE = "https://gmail.googleapis.com/gmail/v1/users/me/";
/** Nie archiviert; Chats können in derselben Liste stehen, sind aber keine Mails */
const EXCLUDED = new Set(["SPAM", "TRASH", "DRAFT", "CHAT"]);
/** Google begrenzt je Konto und Minute; in Summe länger als eine Minute */
const WAITS_MS = [5_000, 15_000, 30_000, 60_000, 60_000];
/** Eine Mail kann Dutzende MB groß sein */
const TIMEOUT_MS = 120_000;

/** Google lehnt eine einzelne Anfrage ab; die übrigen Mails gehen trotzdem */
class GmailStatusError extends Error {
  constructor(
    readonly status: number,
    grund: string,
  ) {
    super(`Gmail: Antwort ${status} (${grund})`);
  }
}

/** Google lehnt diese Mail ab; sonst liegt es an Netz oder Server */
export const isRefusal = (err: unknown) => err instanceof GmailStatusError && err.status < 500;

/** Google begrenzt länger, als Belegt wartet: Das liegt nicht an der einzelnen Mail */
export class GmailThrottledError extends Error {}

export interface GmailOptions {
  abfragen?: OAuthFetch;
  /** Für Tests */
  warten?: (ms: number) => Promise<unknown>;
}

type Felder = [string, string][];
interface GmailMessage {
  labelIds?: string[];
  raw?: string;
}
/** Labels der Mail nennt Google hier nur manchmal */
type HistoryEntry = { message: { id: string; labelIds?: string[] }; labelIds?: string[] };
interface HistoryPage {
  history?: { messagesAdded?: HistoryEntry[]; labelsAdded?: HistoryEntry[]; labelsRemoved?: HistoryEntry[] }[];
  historyId?: string;
  nextPageToken?: string;
}
interface ListPage {
  messages?: { id: string }[];
  nextPageToken?: string;
}

/** Lesende Anfragen an ein Postfach; das Token erneuert sich, denn ein erster Abruf kann Tage dauern */
function connect(
  geheimnis: string,
  adresse: string,
  { abfragen = fetch, warten = (ms) => new Promise((fertig) => setTimeout(fertig, ms)) }: GmailOptions,
) {
  const zugang = googleSecret(geheimnis);
  const token = { wert: "", bis: 0 };
  const anmelden = async () => {
    if (Date.now() >= token.bis) Object.assign(token, await googleToken(zugang, adresse, GMAIL_SCOPE, abfragen));
    return token.wert;
  };
  return async function lesen<T>(pfad: string, felder: Felder = [], versuch = 0): Promise<T> {
    const res = await abfragen(`${BASE}${pfad}${felder.length ? `?${new URLSearchParams(felder)}` : ""}`, {
      redirect: "error",
      headers: { authorization: `Bearer ${await anmelden()}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return (await res.json()) as T;
    const grund = await googleReason(res);
    const begrenzt = res.status === 429 || /limitExceeded|quotaExceeded/i.test(grund);
    const pause = WAITS_MS[versuch];
    if ((begrenzt || res.status >= 500) && pause !== undefined) {
      await warten(pause);
      return lesen<T>(pfad, felder, versuch + 1);
    }
    if (begrenzt)
      throw new GmailThrottledError("Google begrenzt gerade die Anfragen; der nächste Abruf macht dort weiter");
    if (grund === "accessNotConfigured")
      throw new CompanyAccessError("Die Gmail API ist im Google-Cloud-Projekt des Dienstkontos nicht aktiviert");
    if (res.status === 401 || res.status === 403)
      throw new CompanyAccessError(`Google lässt Belegt nicht in dieses Postfach (${grund})`);
    throw new GmailStatusError(res.status, grund);
  };
}
type Lesen = ReturnType<typeof connect>;

/** Stand des Postfachs; zugleich die Prüfung, ob Belegt hineinkommt */
async function currentState(lesen: Lesen): Promise<string> {
  const { historyId } = await lesen<{ historyId?: string }>("profile").catch((err: unknown) => {
    if (err instanceof GmailStatusError && err.status === 400)
      throw new CompanyAccessError("Dieses Konto hat kein Gmail-Postfach, oder Gmail ist dafür abgeschaltet");
    throw err;
  });
  if (!historyId) throw new Error("Gmail: kein Stand in der Antwort");
  return historyId;
}

/** Öffnet das Postfach zur Probe, ohne eine Mail zu lesen; wartet nicht, wenn Google begrenzt */
export const checkGmail = async (geheimnis: string, adresse: string, abfragen?: OAuthFetch): Promise<void> => {
  await currentState(connect(geheimnis, adresse, { abfragen, warten: async () => {} }));
};

async function* pages<T extends { nextPageToken?: string }>(lesen: Lesen, pfad: string, felder: Felder) {
  const naechste = { token: "" };
  do {
    const seite = await lesen<T>(pfad, naechste.token ? [...felder, ["pageToken", naechste.token]] : felder);
    yield seite;
    naechste.token = seite.nextPageToken ?? "";
  } while (naechste.token);
}

interface Candidates {
  neue: Candidate[];
  stand: string;
}

const isWanted = (labelIds: string[] = [], label: string | null) =>
  !labelIds.some((l) => EXCLUDED.has(l)) && (!label || labelIds.includes(label));

async function listIds(lesen: Lesen, label: string | null): Promise<Set<string>> {
  const ids = new Set<string>();
  const felder: Felder = [["maxResults", "500"], ...(label ? ([["labelIds", label]] satisfies Felder) : [])];
  for await (const seite of pages<ListPage>(lesen, "messages", felder))
    for (const m of seite.messages ?? []) ids.add(m.id);
  return ids;
}

/**
 * Alle Kennungen, ohne Entwürfe (Spam und Papierkorb lässt die Liste von sich aus weg). Der Stand zuerst: Was
 * währenddessen dazukommt, liefert der nächste Abruf
 */
async function allMessages(lesen: Lesen, label: string | null): Promise<Candidates> {
  const stand = await currentState(lesen);
  const entwuerfe = label ? new Set<string>() : await listIds(lesen, "DRAFT");
  const ids = [...(await listIds(lesen, label))].filter((id) => !entwuerfe.has(id));
  return { neue: ids.map((id) => ({ id, pruefen: false })), stand };
}

/**
 * Kennungen, die seit dem Stand dazukamen: neu, aus Spam, Papierkorb oder Entwürfen heraus oder in das Label hinein.
 * null, wenn Google den Verlauf nicht mehr kennt
 */
async function changedMessages(lesen: Lesen, seit: string, label: string | null): Promise<Candidates | null> {
  const felder: Felder = [
    ["startHistoryId", seit],
    ["maxResults", "500"],
    ["historyTypes", "messageAdded"],
    ["historyTypes", "labelAdded"],
    ["historyTypes", "labelRemoved"],
  ];
  const ids = new Set<string>();
  const staende: string[] = [];
  try {
    for await (const seite of pages<HistoryPage>(lesen, "history", felder)) {
      if (seite.historyId) staende.push(seite.historyId);
      for (const h of seite.history ?? []) {
        const relevant = [
          // Trägt eine neue Mail das falsche Label, meldet der Verlauf eigens, wenn sich das ändert
          ...(h.messagesAdded ?? []).filter((x) => !x.message.labelIds || isWanted(x.message.labelIds, label)),
          ...(h.labelsAdded ?? []).filter((x) => label && x.labelIds?.includes(label)),
          ...(h.labelsRemoved ?? []).filter((x) => x.labelIds?.some((l) => EXCLUDED.has(l))),
        ];
        for (const { message } of relevant) ids.add(message.id);
      }
    }
  } catch (err) {
    // Google hebt den Verlauf nur begrenzt auf
    if (err instanceof GmailStatusError && err.status === 404) return null;
    throw err;
  }
  // Der Stand der ersten Seite: Was zwischen den Seiten geschah, kommt lieber zweimal als nie
  return { neue: [...ids].map((id) => ({ id, pruefen: true })), stand: staende[0] ?? seit };
}

/** Rohdaten einer Mail; null, wenn es sie nicht mehr gibt oder sie nicht ins Archiv gehört */
async function loadRaw(lesen: Lesen, id: string, label: string | null, pruefen: boolean): Promise<Uint8Array | null> {
  const pfad = `messages/${encodeURIComponent(id)}`;
  const gehoertDazu = async () => isWanted((await lesen<GmailMessage>(pfad, [["format", "minimal"]])).labelIds, label);
  const holen = async () => {
    if (pruefen && !(await gehoertDazu())) return null;
    const mail = await lesen<GmailMessage>(pfad, [["format", "raw"]]);
    if (!isWanted(mail.labelIds, label)) return null;
    const roh = new Uint8Array(Buffer.from(mail.raw ?? "", "base64url"));
    if (isEmptyMail(roh)) throw new GmailStatusError(200, "ohne Rohdaten");
    return roh;
  };
  try {
    return await holen().catch(async (err: unknown) => {
      if (!(err instanceof CompanyAccessError)) throw err;
      // Lässt Google Belegt sonst in das Postfach, betrifft die Ablehnung nur diese Mail
      await currentState(lesen);
      throw new GmailStatusError(403, "nur diese Mail");
    });
  } catch (err) {
    if (!(err instanceof GmailStatusError)) throw err;
    if (err.status === 404) return null;
    // Gibt Google etwas nicht heraus, das ohnehin nicht ins Archiv gehört, etwa einen Chat, ist das kein Fehler
    if (!pruefen && !(await gehoertDazu().catch(() => true))) return null;
    throw err;
  }
}

/** Ein Postfach zum Lesen, mit label nur dessen Mails */
export function openGmail(geheimnis: string, adresse: string, label: string | null, optionen: GmailOptions) {
  const lesen = connect(geheimnis, adresse, optionen);
  return {
    all: () => allMessages(lesen, label),
    changed: (seit: string) => changedMessages(lesen, seit, label),
    load: (id: string, pruefen: boolean) => loadRaw(lesen, id, label, pruefen),
  };
}
