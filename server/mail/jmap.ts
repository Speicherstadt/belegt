import type { Folder, MailboxConnection } from "./polling.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/**
 * Verbindung über JMAP (RFC 8620, RFC 8621), etwa zu Stalwart, mit Basic (Benutzer und Passwort). Den Abruf macht
 * jmap-source.ts. Geschrieben wird nur für die Aktionen nach dem Abholen (createJmapEditor) und beim Zurücklegen einer
 * Mail (jmap-store.ts).
 */

const MAIL = "urn:ietf:params:jmap:mail";
const CORE = "urn:ietf:params:jmap:core";
/** Antwortet der Server so lange nicht zu Ende, bricht die Anfrage ab; sonst warteten alle übrigen Postfächer mit */
const TIMEOUT_MS = 30_000;
/** Für den Inhalt: Eine Mail kann Dutzende MB groß sein */
const CONTENT_TIMEOUT_MS = 120_000;

/** Fehler des Servers: status bei einer HTTP-Antwort, typ, wenn er einen Aufruf ablehnt (RFC 8620, 3.6.2) */
export type JmapError = Error & { status?: number; typ?: string };

export type JmapFetch = (url: string, init: RequestInit) => Promise<Response>;

interface Session {
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  primaryAccounts: Record<string, string>;
}

type MethodCall = [string, Record<string, unknown>, string];
interface Mailbox {
  id: string;
  name: string;
  role: string | null;
  parentId?: string | null;
}

/** Sitzung, Konto und Aufrufe an den eingetragenen Server; Zugangsdaten gehen an keinen anderen Host */
export async function connect(connection: MailboxConnection, fetchRequest: JmapFetch) {
  const baseUrl = `${connection.tls ? "https" : "http"}://${connection.host}:${connection.port}`;
  const headers = {
    authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`,
  };
  const origin = new URL(baseUrl).origin;
  // Zugangsdaten gehen nur an den eingetragenen Server: Eine Sitzung, die auf einen anderen Host zeigt, wird abgelehnt
  const request = async (address: string, init: RequestInit = {}, zeit = TIMEOUT_MS) => {
    const url = new URL(address, baseUrl);
    if (url.origin !== origin) throw new Error(`JMAP: Adresse auf fremdem Host ${url.host} abgelehnt`);
    const res = await fetchRequest(url.toString(), {
      ...init,
      headers: { ...headers, ...(init.headers ?? {}) },
      redirect: "error",
      signal: AbortSignal.timeout(zeit),
    });
    if (!res.ok) throw Object.assign(new Error(`JMAP: Antwort ${res.status}`), { status: res.status });
    return res;
  };
  const session = (await (await request(`${baseUrl}/.well-known/jmap`)).json()) as Session;
  const accountId = session.primaryAccounts?.[MAIL];
  if (!accountId) throw new Error("JMAP: kein Konto für Mail");

  async function callMethods(calls: MethodCall[]): Promise<Record<string, Record<string, unknown>>> {
    const res = await request(session.apiUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ using: [CORE, MAIL], methodCalls: calls }),
    });
    const { methodResponses } = (await res.json()) as { methodResponses: [string, Record<string, unknown>, string][] };
    const responses: Record<string, Record<string, unknown>> = {};
    for (const [name, payload, id] of methodResponses) {
      // Ein Methodenfehler bricht ab, damit der Stand nicht über Mails hinweg vorrückt, die nie geholt wurden
      if (name === "error")
        throw Object.assign(new Error(`JMAP: ${String(payload.type ?? "Fehler")}`), { typ: payload.type });
      responses[id] = payload;
    }
    return responses;
  }

  async function listMailboxes(): Promise<Mailbox[]> {
    const { a } = await callMethods([["Mailbox/get", { accountId, properties: ["name", "role", "parentId"] }, "a"]]);
    return (a?.list as Mailbox[] | undefined) ?? [];
  }

  /** Ordner nach Name oder Rolle (INBOX ist die Rolle inbox) */
  const findMailbox = (mailboxes: Mailbox[], name: string) =>
    mailboxes.find((m) => m.name === name || m.role === name.toLowerCase());

  async function download(blobId: string) {
    const url = session.downloadUrl
      .replace("{accountId}", encodeURIComponent(accountId!))
      .replace("{blobId}", encodeURIComponent(blobId))
      .replace("{type}", encodeURIComponent("message/rfc822"))
      .replace("{name}", "mail.eml");
    return new Uint8Array(await (await request(url, {}, CONTENT_TIMEOUT_MS)).arrayBuffer());
  }

  async function hochladen(raw: Uint8Array): Promise<string> {
    const url = session.uploadUrl.replace("{accountId}", encodeURIComponent(accountId!));
    const init = { method: "POST", headers: { "content-type": "message/rfc822" }, body: new Uint8Array(raw) };
    const res = await request(url, init, CONTENT_TIMEOUT_MS);
    return ((await res.json()) as { blobId: string }).blobId;
  }

  return { accountId, callMethods, listMailboxes, findMailbox, download, hochladen };
}

/** Pfad einer Mailbox aus den Namen ihrer Eltern; Namen sind nur unter Geschwistern eindeutig (RFC 8621, 2) */
function mailboxPath(mailboxes: Mailbox[], m: Mailbox): string {
  const parts = [m.name];
  const visited = new Set([m.id]);
  for (let p = mailboxes.find((x) => x.id === m.parentId); p && !visited.has(p.id); ) {
    visited.add(p.id);
    parts.unshift(p.name);
    const parentId = p.parentId;
    p = mailboxes.find((x) => x.id === parentId);
  }
  return parts.join("/");
}

export const folderOf =
  (mailboxes: Mailbox[]) =>
  (m: Mailbox): Folder => ({
    id: m.id,
    pfad: mailboxPath(mailboxes, m),
    papierkorb: m.role === "trash" || isTrashFolderName(m.name),
  });

/** Alle Ordner des Kontos mit Mailbox-ID und Pfad */
export async function listJmapFolders(
  connection: MailboxConnection,
  fetchRequest: JmapFetch = fetch,
): Promise<Folder[]> {
  const mailboxes = await (await connect(connection, fetchRequest)).listMailboxes();
  return mailboxes.map(folderOf(mailboxes));
}

/** Prüft vor dem Speichern: Sitzung und Ordnerliste, und ob es den Ordner gibt (wie der Abruf ihn findet) */
export async function checkJmapMailbox(
  connection: MailboxConnection,
  fetchRequest: JmapFetch = fetch,
): Promise<boolean> {
  const { listMailboxes, findMailbox } = await connect(connection, fetchRequest);
  return Boolean(findMailbox(await listMailboxes(), connection.folder));
}

/**
 * Aktionen an Mails eines Ordners über Email/set (RFC 8621, 4.6): Schlüsselwörter $seen und $flagged setzen, den Ordner
 * in mailboxIds tauschen (andere Ordner der Mail bleiben); Löschen nimmt die Mail aus dem abgeholten Ordner und nur,
 * wenn sie in keinem anderen liegt, destroy. Jede Aktion wirft, wenn der Server sie ablehnt (notUpdated,
 * notDestroyed); mit dem Typ notFound, wenn es die Mail nicht mehr gibt.
 */
export async function createJmapEditor(connection: MailboxConnection, fetchRequest: JmapFetch = fetch) {
  const { accountId, callMethods, listMailboxes, findMailbox, download } = await connect(connection, fetchRequest);
  const mailboxes = await listMailboxes();
  const sourceMailbox = findMailbox(mailboxes, connection.folder);
  if (!sourceMailbox) throw new Error(`JMAP: Ordner ${connection.folder} nicht gefunden`);

  /** Die Mail, wenn es sie gibt und sie noch im Ordner liegt */
  async function messageInMailbox(id: string) {
    const { g } = await callMethods([
      ["Email/get", { accountId, ids: [id], properties: ["blobId", "mailboxIds"] }, "g"],
    ]);
    const e = (g?.list as { id: string; blobId: string; mailboxIds: Record<string, boolean> }[] | undefined)?.find(
      (x) => x.id === id,
    );
    return e?.mailboxIds?.[sourceMailbox!.id] ? e : null;
  }

  async function applyChange(requestBody: Record<string, unknown>, id: string, field: "notUpdated" | "notDestroyed") {
    const { s } = await callMethods([["Email/set", { accountId, ...requestBody }, "s"]]);
    const rejection = (s?.[field] as Record<string, { type?: string; description?: string }> | undefined)?.[id];
    if (rejection)
      throw Object.assign(new Error(`JMAP: ${rejection.type ?? "abgelehnt"}`), { typ: rejection.type ?? null });
  }
  const updateMessage = (id: string, patch: Record<string, unknown>) =>
    applyChange({ update: { [id]: patch } }, id, "notUpdated");

  return {
    /** Der Zielordner über die Mailbox-ID, null, wenn es ihn nicht gibt */
    ziel: (id: string) => {
      const m = mailboxes.find((x) => x.id === id);
      return m ? folderOf(mailboxes)(m) : null;
    },
    gibtEs: async (id: string) => Boolean(await messageInMailbox(id)),
    roh: async (id: string) => {
      const e = await messageInMailbox(id);
      return e ? download(e.blobId) : null;
    },
    schluesselwort: (id: string, wort: "$seen" | "$flagged") => updateMessage(id, { [`keywords/${wort}`]: true }),
    verschieben: (id: string, zielId: string) =>
      updateMessage(id, { [`mailboxIds/${sourceMailbox.id}`]: null, [`mailboxIds/${zielId}`]: true }),
    // Liegt die Mail auch in anderen Ordnern (Labels), nimmt Belegt sie nur aus dem abgeholten; destroy träfe sie
    // überall. Liegt sie nur hier, geht das nicht (eine Email gehört zu mindestens einer Mailbox, RFC 8621, 4.1.1):
    // dann destroy
    loeschen: async (id: string) => {
      const e = await messageInMailbox(id);
      if (!e) throw Object.assign(new Error("JMAP: notFound"), { typ: "notFound" });
      const otherMailboxes = Object.keys(e.mailboxIds).filter((m) => m !== sourceMailbox.id && e.mailboxIds[m]);
      if (otherMailboxes.length) await updateMessage(id, { [`mailboxIds/${sourceMailbox.id}`]: null });
      else await applyChange({ destroy: [id] }, id, "notDestroyed");
    },
  };
}
