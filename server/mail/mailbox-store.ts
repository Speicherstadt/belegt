import type { ImapFlow } from "imapflow";
import { isReturnFolder, sameFolderName } from "../../shared/api/documents.ts";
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
  /** Ordner auf der obersten Ebene, bei Bedarf angelegt; einer in anderer Schreibweise genügt */
  ensureFolder(name: string): Promise<Ordner>;
  isReturnFolder(folder: Ordner): boolean;
  /** Ist es der Ordner, der bei einer Quelle eingetragen ist? */
  isConfigured(folder: Ordner, configured: string): boolean;
  /** Gilt für die folgenden Aufrufe */
  open(folder: Ordner): Promise<void>;
  find(query: MailQuery): Promise<StoredAddress[]>;
  /**
   * address null: Der Server nennt die Adresse der neuen Mail nicht sicher. existed: Er hat sie nicht angenommen, weil er
   * die Mail unter address für dieselbe hält; ob das stimmt, prüft der Aufrufer, und erst keep ändert daran etwas
   */
  append(raw: Uint8Array, receivedAt: Date | null): Promise<{ address: StoredAddress | null; existed: boolean }>;
  /** Sorgt dafür, dass eine vorgefundene Mail im geöffneten Ordner liegt und das Leeren des Papierkorbs sie nicht mitnimmt */
  keep(address: StoredAddress): Promise<void>;
  /** null: Unter dieser Adresse liegt nichts, auch wenn der Server den Ordner neu nummeriert hat */
  load(address: StoredAddress): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

/** Der Teil für IMAP an einer offenen Verbindung; Tests nehmen einen eigenen (test-postfach.ts) */
export interface ImapStore {
  /** Gibt den Pfad zurück, auch wenn es den Ordner schon gibt */
  ensureFolder(name: string): Promise<string>;
  open(path: string): Promise<{ uidValidity: number }>;
  find(query: MailQuery): Promise<number[]>;
  /** null: Der Server nennt die UID nicht, und die Mail ließ sich nicht Byte für Byte wiederfinden */
  append(raw: Uint8Array, receivedAt: Date | null): Promise<number | null>;
  load(uid: number): Promise<Uint8Array | null>;
}

/**
 * imapflow: APPEND wirft, wenn der Server ablehnt. Ohne UIDPLUS (RFC 4315) rät imapflow die UID aus der Zahl der Mails, und
 * eine zugleich eintreffende wäre dann die falsche; Belegt sucht die Mail in diesem Fall selbst
 */
export function imapStore(client: ImapFlow): ImapStore {
  const target = () => (client.mailbox ? client.mailbox.path : "");
  const findSize = async (size: number) =>
    (await client.search({ larger: size - 1, smaller: size + 1 }, { uid: true })) || [];
  const load = async (uid: number) => {
    const n = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
    return n && n.uid === uid && n.source ? new Uint8Array(n.source) : null;
  };
  return {
    async ensureFolder(name) {
      const path = `${client.namespace?.prefix ?? ""}${name}`;
      // Zuerst nachsehen: Nicht jeder Server sagt beim Anlegen mit ALREADYEXISTS, dass es den Ordner schon gibt
      const paths = (await client.list()).map((o) => o.path);
      const existing = paths.find((p) => p === path) ?? paths.find((p) => sameFolderName(p, path));
      if (existing) return existing;
      return (await client.mailboxCreate(path)).path;
    },
    async open(path) {
      return { uidValidity: Number((await client.mailboxOpen(path)).uidValidity) };
    },
    async find({ messageId, size }) {
      if (!messageId) return findSize(size);
      return (await client.search({ header: { "message-id": messageId } }, { uid: true })) || [];
    },
    async append(raw, receivedAt) {
      const r = await client.append(target(), Buffer.from(raw), ["\\Seen"], receivedAt ?? undefined);
      if (!r) throw new Error("IMAP: Ablegen abgelehnt");
      // uidValidity steht nur da, wenn der Server die UID selbst genannt hat
      if (r.uid && r.uidValidity) return r.uid;
      // Ab hier liegt sie im Postfach: Scheitert die Suche, ist nur die UID unbekannt
      const same = await findSize(raw.byteLength).catch(() => []);
      for (const uid of same.toReversed().slice(0, 5)) {
        const stored = await load(uid).catch(() => null);
        if (stored && Buffer.from(stored).equals(raw)) return uid;
      }
      return null;
    },
    load,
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
  return {
    folders,
    async ensureFolder(name) {
      const path = await store.ensureFolder(name);
      return { id: path, pfad: path, papierkorb: false };
    },
    isReturnFolder: ({ pfad }) => isReturnFolder(pfad, mailbox.praefix),
    // Nur INBOX gilt in jeder Schreibweise (RFC 9051, 5.1)
    isConfigured: ({ id }, configured) =>
      id === configured || (id.toUpperCase() === "INBOX" && configured.toUpperCase() === "INBOX"),
    async open(folder) {
      Object.assign(opened, await store.open(folder.id));
    },
    find: async (query) => (await store.find(query)).map((uid) => ({ ...opened, uid })),
    async append(raw, receivedAt) {
      const uid = await store.append(raw, receivedAt);
      return { address: uid === null ? null : { ...opened, uid }, existed: false };
    },
    keep: async () => {},
    load: async (address) =>
      "uid" in address && address.uidValidity === opened.uidValidity ? store.load(address.uid) : null,
    close: () => mailbox.schliessen(),
  };
}
