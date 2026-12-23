import { papierkorbName } from "./papierkorb.ts";
import type { Folder, MailboxConnection } from "./polling.ts";

/**
 * Abruf über JMAP (RFC 8620, RFC 8621), etwa von Stalwart. Beim ersten Abruf alle Mails des Ordners, danach nur, was
 * seit dem gemerkten Stand neu in den Ordner kam (Email/changes). Kann der Server das nicht mehr berechnen, holt Belegt
 * den Ordner neu; doppelte erkennt die Aufnahme am Hash. Anmeldung mit Basic (Benutzer und Passwort). Geschrieben wird
 * nur für die Aktionen nach dem Abholen (jmapBearbeiten).
 */

const MAIL = "urn:ietf:params:jmap:mail";
const CORE = "urn:ietf:params:jmap:core";
const PAGE_SIZE = 100;

export type JmapFetch = (url: string, init: RequestInit) => Promise<Response>;

interface Session {
  apiUrl: string;
  downloadUrl: string;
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
async function connect(connection: MailboxConnection, fetchRequest: JmapFetch) {
  const baseUrl = `${connection.tls ? "https" : "http"}://${connection.host}:${connection.port}`;
  const headers = {
    authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`,
  };
  const origin = new URL(baseUrl).origin;
  // Zugangsdaten gehen nur an den eingetragenen Server: Eine Sitzung, die auf einen anderen Host zeigt, wird abgelehnt
  const request = async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, baseUrl);
    if (url.origin !== origin) throw new Error(`JMAP: Adresse auf fremdem Host ${url.host} abgelehnt`);
    const res = await fetchRequest(url.toString(), {
      ...init,
      headers: { ...headers, ...(init.headers ?? {}) },
      redirect: "error",
    });
    if (!res.ok) throw new Error(`JMAP: Antwort ${res.status}`);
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
    return new Uint8Array(await (await request(url)).arrayBuffer());
  }

  return { accountId, callMethods, listMailboxes, findMailbox, download };
}

/** Holt neue Mails; ingest bekommt Rohdaten und Email-ID. Gibt den neuen Stand zurück */
export async function pollJmap(
  connection: MailboxConnection,
  state: string | null,
  ingest: (raw: Uint8Array, id: string) => Promise<void>,
  fetchRequest: JmapFetch = fetch,
): Promise<string> {
  const {
    accountId,
    callMethods,
    listMailboxes,
    findMailbox,
    download: downloadBlob,
  } = await connect(connection, fetchRequest);
  const mailbox = findMailbox(await listMailboxes(), connection.folder);
  if (!mailbox) throw new Error(`JMAP: Ordner ${connection.folder} nicht gefunden`);

  async function download(ids: string[]) {
    if (!ids.length) return;
    const { g } = await callMethods([["Email/get", { accountId, ids, properties: ["blobId", "mailboxIds"] }, "g"]]);
    for (const e of (g?.list as { id: string; blobId: string; mailboxIds: Record<string, boolean> }[] | undefined) ??
      []) {
      if (!e.mailboxIds?.[mailbox!.id]) continue;
      await ingest(await downloadBlob(e.blobId), e.id);
    }
  }

  async function alles(): Promise<string> {
    // Den Stand zuerst: Was während des Abrufs dazukommt, liefert der nächste Abruf über Email/changes
    const { s } = await callMethods([["Email/get", { accountId, ids: [] }, "s"]]);
    const newState = String(s?.state ?? "");
    for (let position = 0; ; ) {
      const { q } = await callMethods([
        [
          "Email/query",
          {
            accountId,
            filter: { inMailbox: mailbox!.id },
            sort: [{ property: "receivedAt", isAscending: true }],
            position,
            limit: PAGE_SIZE,
          },
          "q",
        ],
      ]);
      const ids = (q?.ids as string[] | undefined) ?? [];
      await download(ids);
      // Der Server darf kürzere Seiten liefern als erbeten (RFC 8620, 5.5); fertig erst ohne weitere Ids
      position += ids.length;
      if (!ids.length || (typeof q?.total === "number" && position >= q.total)) return newState;
    }
  }

  if (!state) return alles();
  let currentState = state;
  for (;;) {
    // Höchstens eine Seite Änderungen, damit das folgende Email/get unter maxObjectsInGet des Servers bleibt
    const { c } = await callMethods([
      ["Email/changes", { accountId, sinceState: currentState, maxChanges: PAGE_SIZE }, "c"],
    ]).catch((err: Error & { typ?: string }) => {
      if (err.typ === "cannotCalculateChanges") return { c: null };
      throw err;
    });
    if (!c) return alles();
    // Neu angelegt oder in den Ordner verschoben
    await download([...((c?.created as string[]) ?? []), ...((c?.updated as string[]) ?? [])]);
    currentState = String(c?.newState ?? currentState);
    if (!c?.hasMoreChanges) return currentState;
  }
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

const toFolder =
  (mailboxes: Mailbox[]) =>
  (m: Mailbox): Folder => ({
    id: m.id,
    pfad: mailboxPath(mailboxes, m),
    papierkorb: m.role === "trash" || papierkorbName(m.name),
  });

/** Alle Ordner des Kontos mit Mailbox-ID und Pfad */
export async function listJmapFolders(
  connection: MailboxConnection,
  fetchRequest: JmapFetch = fetch,
): Promise<Folder[]> {
  const mailboxes = await (await connect(connection, fetchRequest)).listMailboxes();
  return mailboxes.map(toFolder(mailboxes));
}

/** Prüft vor dem Speichern: Sitzung und Ordnerliste, und ob es den Ordner gibt (wie pollJmap ihn findet) */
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
      return m ? toFolder(mailboxes)(m) : null;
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
