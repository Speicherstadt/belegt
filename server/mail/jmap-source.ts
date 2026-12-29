import type { Transaction } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import type { mailboxSourcesTable } from "../db/schema.ts";
import { isEmptyMail } from "./empty-mail.ts";
import { connect, type JmapError } from "./jmap.ts";
import { drainQueue, enqueue, removeFromQueue, SLICE_MS } from "./mail-queue.ts";
import type { MailboxConnection, MailboxPollingOptions } from "./polling.ts";

/*
 * Abruf eines Ordners über JMAP. Beim ersten Mal alle Kennungen des Ordners, danach nur, was seit dem gemerkten Stand
 * neu hineinkam (Email/changes); kann der Server das nicht mehr berechnen, liest Belegt die Liste neu. Geholt wird über
 * die Warteschlange (mail-queue.ts); was angekommen ist, vergisst sie, doppelte erkennt die Aufnahme am Hash.
 */

const PAGE = 100;

type Jmap = Awaited<ReturnType<typeof connect>>;
interface MailInfo {
  id: string;
  blobId: string;
  mailboxIds: Record<string, boolean>;
}

/**
 * Alle Kennungen des Ordners, älteste zuerst. Verschwindet währenddessen eine Mail, rücken die folgenden nach vorn, und
 * die nächste Seite begänne zu weit hinten. Darum beginnt jede Seite mit einer schon bekannten Kennung; ist es keine,
 * geht Belegt eine Seite zurück. Was dazukommt, liefert der nächste Abruf über Email/changes
 */
async function listFolder({ accountId: konto, callMethods: aufrufen }: Jmap, folderId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const page = async (position: number): Promise<string[]> => {
    const { q } = await aufrufen([
      [
        "Email/query",
        {
          accountId: konto,
          filter: { inMailbox: folderId },
          sort: [{ property: "receivedAt", isAscending: true }],
          position,
          limit: PAGE,
        },
        "q",
      ],
    ]);
    return (q?.ids as string[] | undefined) ?? [];
  };
  const at = { position: 0 };
  for (;;) {
    const found = await page(at.position);
    if (at.position > 0 && !(found[0] !== undefined && ids.has(found[0]))) {
      at.position = Math.max(0, at.position - PAGE);
      continue;
    }
    for (const id of found) ids.add(id);
    // Der Server darf kürzere Seiten liefern als erbeten (RFC 8620, 5.5); fertig erst, wenn nichts mehr folgt
    if (found.length <= 1) return ids;
    at.position += found.length - 1;
  }
}

/** Alles im Ordner. Den Stand zuerst: Was während des Lesens dazukommt, liefert der nächste Abruf */
async function allMails(jmap: Jmap, folderId: string) {
  const { s } = await jmap.callMethods([["Email/get", { accountId: jmap.accountId, ids: [] }, "s"]]);
  return { ids: await listFolder(jmap, folderId), state: String(s?.state ?? "") };
}

/** Neu angelegt oder geändert, also vielleicht in den Ordner verschoben; null, wenn der Server den Stand nicht mehr kennt */
async function changedMails({ accountId: konto, callMethods: aufrufen }: Jmap, since: string) {
  const ids = new Set<string>();
  const at = { state: since };
  for (;;) {
    const { c } = await aufrufen([
      ["Email/changes", { accountId: konto, sinceState: at.state, maxChanges: PAGE }, "c"],
    ]).catch((err: JmapError) => {
      if (err.typ === "cannotCalculateChanges") return { c: null };
      throw err;
    });
    if (!c) return null;
    for (const id of [...((c.created as string[]) ?? []), ...((c.updated as string[]) ?? [])]) ids.add(id);
    const next = String(c.newState ?? at.state);
    if (!c.hasMoreChanges) return { ids, state: next };
    // Kommt der Server nicht voran, hilft nur die ganze Liste
    if (next === at.state) return null;
    at.state = next;
  }
}

/** Lädt Mails des Ordners; ihre Angaben fragt es seitenweise ab, scheitert das, einzeln */
function mailLoader({ accountId: konto, callMethods: aufrufen, download: laden }: Jmap, folderId: string) {
  const known = new Map<string, MailInfo | null>();
  const lookUp = async (ids: string[]) => {
    const { g } = await aufrufen([["Email/get", { accountId: konto, ids, properties: ["blobId", "mailboxIds"] }, "g"]]);
    const list = new Map(((g?.list as MailInfo[] | undefined) ?? []).map((e) => [e.id, e]));
    for (const id of ids) known.set(id, list.get(id) ?? null);
  };
  return async (id: string, waiting: () => string[]): Promise<Uint8Array | null> => {
    if (!known.has(id)) {
      known.clear();
      await lookUp(waiting().slice(0, PAGE)).catch(async (err) => {
        if (isFatal(err)) throw err;
        await lookUp([id]);
      });
    }
    const mail = known.get(id);
    if (!mail?.mailboxIds?.[folderId]) return null;
    const raw = await laden(mail.blobId).catch(async (err: JmapError) => {
      if (err.status === 429 || !isRefusal(err)) throw err;
      // Liegt es an dieser Mail? Die Schnittstelle sagt, ob der Zugang noch gilt und ob es die Mail noch gibt
      await lookUp([id]);
      if (!known.get(id)?.mailboxIds?.[folderId]) return null;
      throw Object.assign(err, { onlyThisMail: true });
    });
    if (!raw) return null;
    if (isEmptyMail(raw)) throw Object.assign(new Error("JMAP: Die Mail kam leer an"), { empty: true });
    return raw;
  };
}

/** Anmeldung abgelehnt oder gedrosselt: Das trifft jede Mail, außer der Zugang gilt nachweislich noch (mailLoader) */
const isFatal = (err: unknown) => {
  const { status = 0, onlyThisMail } = (err ?? {}) as JmapError & { onlyThisMail?: true };
  return !onlyThisMail && [401, 403, 429].includes(status);
};
const isRefusal = (err: unknown) => {
  const { status = 0, typ, empty } = (err ?? {}) as JmapError & { empty?: true };
  return Boolean(empty || typ) || (status >= 400 && status < 500);
};

export interface JmapSteps {
  aufnehmen: (roh: Uint8Array, id: string) => Promise<void>;
  /** Schreibt den Stand und in derselben Transaktion mit */
  speichern: (stand: { jmapStand: string }, mit: (tx: Transaction) => Promise<unknown>) => Promise<unknown>;
}

/** Holt neue Mails. unfertig: Es warten noch welche auf den nächsten Abruf */
export async function fetchJmapSource(
  db: Database,
  q: Pick<typeof mailboxSourcesTable.$inferSelect, "id" | "jmapStand">,
  zugang: MailboxConnection,
  { aufnehmen, speichern }: JmapSteps,
  { fetchRequest: abfragen = fetch, abschnittMs = SLICE_MS }: MailboxPollingOptions,
): Promise<{ unfertig: boolean }> {
  const ende = Date.now() + abschnittMs;
  const jmap = await connect(zugang, abfragen);
  const folder = jmap.findMailbox(await jmap.listMailboxes(), zugang.folder);
  if (!folder) throw new Error(`JMAP: Ordner ${zugang.folder} nicht gefunden`);
  const { ids, state } =
    (q.jmapStand ? await changedMails(jmap, q.jmapStand) : null) ?? (await allMails(jmap, folder.id));
  await speichern({ jmapStand: state }, (tx) =>
    enqueue(
      tx,
      q.id,
      [...ids].map((id) => ({ id, pruefen: false })),
    ),
  );
  const load = mailLoader(jmap, folder.id);
  return drainQueue(db, q.id, ende, {
    load: ({ id }, waiting) => load(id, waiting),
    aufnehmen,
    fetched: (id) => removeFromQueue(db, q.id, id),
    isRefusal,
    isFatal,
    server: "Der Server",
  });
}
