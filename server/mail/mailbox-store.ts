import type { ImapFlow } from "imapflow";
import type { quellen } from "../db/schema.ts";
import type { Oeffnen, Ordner, Zugang } from "./abruf.ts";

/*
 * Eine Mail in ein Postfach legen, für das Zurücklegen aus dem Archiv (return-mail.ts): hier die gemeinsame
 * Schnittstelle und IMAP, JMAP in jmap-store.ts.
 */

type MailboxKind = (typeof quellen.$inferSelect)["art"];

/** Arten von Postfächern, in die Belegt Mails legen darf; eine Art mit reinem Leserecht steht hier mit false */
const CAN_STORE: Record<MailboxKind, boolean> = { imap: true, jmap: true };
export const canStoreMail = (q: { art: MailboxKind }) => CAN_STORE[q.art] ?? false;

/** Woran der Mailserver eine schon abgelegte Mail finden soll; ohne Message-ID über die Größe */
export interface MailQuery {
  messageId: string | null;
  size: number;
}

/** Adresse einer Mail im geöffneten Ordner: IMAP mit UIDVALIDITY und UID, JMAP mit der Email-ID */
export type StoredAddress = { uidValidity: number; uid: number } | { jmapId: string };

export interface MailboxStore {
  folders(): Promise<Ordner[]>;
  /** Ordner auf der obersten Ebene, bei Bedarf angelegt */
  ensureFolder(name: string): Promise<Ordner>;
  /** Ist es der Ordner, der bei einer Quelle eingetragen ist? */
  isConfigured(folder: Ordner, configured: string): boolean;
  /** Gilt für die folgenden Aufrufe */
  open(folder: Ordner): Promise<void>;
  find(query: MailQuery): Promise<StoredAddress[]>;
  /** null: Der Server nennt die Adresse der neuen Mail nicht */
  append(raw: Uint8Array, receivedAt: Date | null): Promise<StoredAddress | null>;
  load(address: StoredAddress): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

/** Der Teil für IMAP an einer offenen Verbindung; Tests nehmen einen eigenen (test-postfach.ts) */
export interface ImapStore {
  /** Gibt den Pfad zurück, auch wenn es den Ordner schon gibt */
  ensureFolder(name: string): Promise<string>;
  open(path: string): Promise<{ uidValidity: number }>;
  find(query: MailQuery): Promise<number[]>;
  append(raw: Uint8Array, receivedAt: Date | null): Promise<number | null>;
  load(uid: number): Promise<Uint8Array | null>;
}

/** imapflow: APPEND wirft, wenn der Server ablehnt; die UID kommt mit UIDPLUS oder aus einer Suche danach */
export function imapStore(client: ImapFlow): ImapStore {
  const target = () => (client.mailbox ? client.mailbox.path : "");
  return {
    async ensureFolder(name) {
      const path = `${client.namespace?.prefix ?? ""}${name}`;
      // Zuerst nachsehen: Nicht jeder Server sagt beim Anlegen mit ALREADYEXISTS, dass es den Ordner schon gibt
      if ((await client.list()).some((o) => o.path === path)) return path;
      return (await client.mailboxCreate(path)).path;
    },
    async open(path) {
      return { uidValidity: Number((await client.mailboxOpen(path)).uidValidity) };
    },
    async find({ messageId, size }) {
      const found = await client.search(
        messageId ? { header: { "message-id": messageId } } : { larger: size - 1, smaller: size + 1 },
        { uid: true },
      );
      return found || [];
    },
    async append(raw, receivedAt) {
      const r = await client.append(target(), Buffer.from(raw), ["\\Seen"], receivedAt ?? undefined);
      if (!r) throw new Error("IMAP: Ablegen abgelehnt");
      return r.uid ?? null;
    },
    async load(uid) {
      const n = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      return n && n.uid === uid && n.source ? new Uint8Array(n.source) : null;
    },
  };
}

/** Öffnet ein Postfach zum Ablegen; angemeldet wird am Posteingang, den jedes Konto hat */
export async function openImapStore(access: Zugang, openMailbox: Oeffnen): Promise<MailboxStore> {
  const mailbox = await openMailbox({ ...access, ordner: "INBOX", schreiben: true });
  const { ablage: store, ordner: folders } = mailbox;
  if (!store || !folders) {
    await mailbox.schliessen().catch(() => {});
    throw new Error("Das Postfach lässt sich nicht zum Schreiben öffnen");
  }
  const opened = { uidValidity: 0 };
  const uidOf = (a: StoredAddress) => ("uid" in a ? a.uid : 0);
  return {
    folders,
    async ensureFolder(name) {
      const path = await store.ensureFolder(name);
      return { id: path, pfad: path, papierkorb: false };
    },
    // Nur INBOX gilt in jeder Schreibweise (RFC 9051, 5.1)
    isConfigured: ({ id }, configured) =>
      id === configured || (id.toUpperCase() === "INBOX" && configured.toUpperCase() === "INBOX"),
    async open(folder) {
      Object.assign(opened, await store.open(folder.id));
    },
    find: async (query) => (await store.find(query)).map((uid) => ({ ...opened, uid })),
    async append(raw, receivedAt) {
      const uid = await store.append(raw, receivedAt);
      return uid === null ? null : { ...opened, uid };
    },
    load: (address) => store.load(uidOf(address)),
    close: () => mailbox.schliessen(),
  };
}
