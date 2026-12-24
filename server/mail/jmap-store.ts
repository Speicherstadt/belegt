import type { Zugang } from "./abruf.ts";
import { type Abfragen, folderOf, verbinden } from "./jmap.ts";
import type { MailboxStore, StoredAddress } from "./mailbox-store.ts";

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
export async function openJmapStore(access: Zugang, request: Abfragen = fetch): Promise<MailboxStore> {
  const jmap = await verbinden(access, request);
  const accountId = jmap.konto;
  const mailboxes = await jmap.mailboxen();
  const opened = { id: "" };
  const idOf = (a: StoredAddress) => ("jmapId" in a ? a.jmapId : "");
  return {
    folders: async () => mailboxes.map(folderOf(mailboxes)),
    async ensureFolder(name) {
      const existing = mailboxes.find((x) => x.name === name && !x.parentId);
      if (existing) return folderOf(mailboxes)(existing);
      const { s } = await jmap.aufrufen([
        ["Mailbox/set", { accountId, create: { folder: { name, parentId: null, isSubscribed: true } } }, "s"],
      ]);
      assertAccepted(rejection(s, "notCreated", "folder"));
      const id = (s?.created as Record<string, { id: string }> | undefined)?.folder?.id;
      if (!id) throw new Error("JMAP: Ordner nicht angelegt");
      return { id, pfad: name, papierkorb: false };
    },
    isConfigured: ({ id }, configured) => jmap.finden(mailboxes, configured)?.id === id,
    async open(folder) {
      opened.id = folder.id;
    },
    async find({ messageId, size }) {
      const filter = messageId ? { header: ["Message-ID", messageId] } : { minSize: size, maxSize: size + 1 };
      const { q } = await jmap.aufrufen([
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
      const { i } = await jmap.aufrufen([["Email/import", { accountId, emails: { mail } }, "i"]]);
      const rejected = rejection(i, "notCreated", "mail");
      if (rejected?.type === "alreadyExists" && rejected.existingId) {
        // Der Server hält gleiche Mails nur einmal: Dann kommt die vorhandene zusätzlich in den Ordner
        const id = rejected.existingId;
        const update = { [id]: { [`mailboxIds/${opened.id}`]: true } };
        const { s } = await jmap.aufrufen([["Email/set", { accountId, update }, "s"]]);
        assertAccepted(rejection(s, "notUpdated", id));
        return { jmapId: id };
      }
      assertAccepted(rejected);
      const id = (i?.created as Record<string, { id: string }> | undefined)?.mail?.id;
      return id ? { jmapId: id } : null;
    },
    async load(address) {
      const { g } = await jmap.aufrufen([
        ["Email/get", { accountId, ids: [idOf(address)], properties: ["blobId"] }, "g"],
      ]);
      const [mail] = (g?.list as { blobId: string }[] | undefined) ?? [];
      return mail ? jmap.laden(mail.blobId) : null;
    },
    close: async () => {},
  };
}
