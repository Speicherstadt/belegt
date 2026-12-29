import { isReturnFolder, sameFolderName } from "../../shared/api/documents.ts";
import { connect, folderOf, type JmapFetch } from "./jmap.ts";
import type { MailboxStore, StoredAddress } from "./mailbox-store.ts";
import type { MailboxConnection } from "./polling.ts";

type Rejected = { type?: string; existingId?: string };

/** Wirft, was ein Aufruf an einem Eintrag ablehnt, mit dem Typ aus RFC 8620, 5.3 */
function assertAccepted(rejected: Rejected | undefined) {
  if (rejected) throw Object.assign(new Error(`JMAP: ${rejected.type ?? "abgelehnt"}`), { typ: rejected.type ?? null });
}
/** Der abgelehnte Eintrag aus notCreated oder notUpdated */
const rejection = (response: Record<string, unknown> | undefined, field: string, id: string) =>
  (response?.[field] as Record<string, Rejected> | null | undefined)?.[id];

/** RFC 8620, 1.4: UTCDate ohne Bruchteile, wenn sie null sind */
const utcDate = (d: Date) => d.toISOString().replace(".000Z", "Z");

/** Mails über JMAP ablegen: hochladen (RFC 8620, 6.1), dann Email/import (RFC 8621, 4.8) */
export async function openJmapStore(access: MailboxConnection, request: JmapFetch = fetch): Promise<MailboxStore> {
  const jmap = await connect(access, request);
  const accountId = jmap.accountId;
  const mailboxes = await jmap.listMailboxes();
  const opened = { id: "" };
  const idOf = (a: StoredAddress) => ("jmapId" in a ? a.jmapId : "");
  return {
    folders: async () => mailboxes.map(folderOf(mailboxes)),
    async ensureFolder(name) {
      const top = mailboxes.filter((x) => !x.parentId);
      const existing = top.find((x) => x.name === name) ?? top.find((x) => sameFolderName(x.name, name));
      if (existing) return folderOf(mailboxes)(existing);
      const { s } = await jmap.callMethods([
        ["Mailbox/set", { accountId, create: { folder: { name, parentId: null, isSubscribed: true } } }, "s"],
      ]);
      assertAccepted(rejection(s, "notCreated", "folder"));
      const id = (s?.created as Record<string, { id: string }> | undefined)?.folder?.id;
      if (!id) throw new Error("JMAP: Ordner nicht angelegt");
      return { id, pfad: name, papierkorb: false };
    },
    isReturnFolder: ({ pfad }) => isReturnFolder(pfad),
    isConfigured: ({ id }, configured) => jmap.findMailbox(mailboxes, configured)?.id === id,
    async open(folder) {
      opened.id = folder.id;
    },
    async find({ messageId, size }) {
      const filter = messageId ? { header: ["Message-ID", messageId] } : { minSize: size, maxSize: size + 1 };
      const { q } = await jmap.callMethods([
        ["Email/query", { accountId, filter: { inMailbox: opened.id, ...filter } }, "q"],
      ]);
      return ((q?.ids as string[] | undefined) ?? []).map((jmapId) => ({ jmapId }));
    },
    async append(raw, receivedAt) {
      const blobId = await jmap.hochladen(raw);
      const mail = {
        blobId,
        mailboxIds: { [opened.id]: true },
        keywords: { $seen: true },
        ...(receivedAt ? { receivedAt: utcDate(receivedAt) } : {}),
      };
      const { i } = await jmap.callMethods([["Email/import", { accountId, emails: { mail } }, "i"]]);
      const rejected = rejection(i, "notCreated", "mail");
      // Erlaubt auch bei anderem Inhalt, etwa schon bei gleicher Message-ID (RFC 8621, 4.8)
      if (rejected?.type === "alreadyExists" && rejected.existingId)
        return { address: { jmapId: rejected.existingId }, existed: true };
      assertAccepted(rejected);
      const id = (i?.created as Record<string, { id: string }> | undefined)?.mail?.id;
      return { address: id ? { jmapId: id } : null, existed: false };
    },
    async keep(address) {
      const id = idOf(address);
      const { g } = await jmap.callMethods([["Email/get", { accountId, ids: [id], properties: ["mailboxIds"] }, "g"]]);
      const [mail] = (g?.list as { mailboxIds: Record<string, boolean> }[] | undefined) ?? [];
      if (!mail) throw new Error("JMAP: Mail nicht gefunden");
      // Papierkorb und Spam leeren viele Server und Programme von selbst, und mit ihnen die Mail auch aus dem Zielordner
      const emptied = mailboxes.filter(
        (x) => mail.mailboxIds[x.id] && (x.role === "junk" || folderOf(mailboxes)(x).papierkorb),
      );
      const patch = {
        ...(mail.mailboxIds[opened.id] ? {} : { [`mailboxIds/${opened.id}`]: true }),
        ...Object.fromEntries(emptied.map((x) => [`mailboxIds/${x.id}`, null])),
      };
      if (!Object.keys(patch).length) return;
      const { s } = await jmap.callMethods([["Email/set", { accountId, update: { [id]: patch } }, "s"]]);
      assertAccepted(rejection(s, "notUpdated", id));
    },
    async load(address) {
      const { g } = await jmap.callMethods([
        ["Email/get", { accountId, ids: [idOf(address)], properties: ["blobId"] }, "g"],
      ]);
      const [mail] = (g?.list as { blobId: string }[] | undefined) ?? [];
      return mail ? jmap.download(mail.blobId) : null;
    },
    close: async () => {},
  };
}
