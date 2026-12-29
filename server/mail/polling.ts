import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isReturnFolder } from "../../shared/api/documents.ts";
import type { FetchResult, MailboxFolder, MailSource } from "../../shared/api/operations.ts";
import { canWriteToMailbox } from "../../shared/mailbox-kinds.ts";
import { decrypt, encrypt } from "../crypto.ts";
import { type Transaction, withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { mailboxSourcesTable } from "../db/schema.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import { type MailboxMessageAddress, queueMailboxAction } from "./actions.ts";
import { fetchAllFolders } from "./all-folders.ts";
import { describePollError } from "./check-connection.ts";
import { assertCompanyMailbox, loadCompanyApp } from "./company-access.ts";
import { CompanyAccessError, NO_COMPANY_ACCESS } from "./company-access-error.ts";
import { microsoftMailToken } from "./company-providers.ts";
import { fetchFolder } from "./fetch-folder.ts";
import { fetchGmailSource, GMAIL_READ_ONLY } from "./gmail-source.ts";
import type { JmapFetch } from "./jmap.ts";
import { fetchJmapSource } from "./jmap-source.ts";
import type { MailFolder } from "./mail-folders.ts";
import { ingestMail } from "./mail-import.ts";
import { assertActive, MailboxInactiveError } from "./mailbox-active.ts";
import type { ImapStore } from "./mailbox-store.ts";
import { missingMails } from "./missing-mails.ts";
import { type OAuthConfig, refreshAccessToken } from "./oauth.ts";
import { acquirePollLease, LEASE_HEARTBEAT_MS, releasePollLease, renewPollLease } from "./poll-lease.ts";
import { returnedMail } from "./returned-mails.ts";
import { type Bearbeiten, type MailboxActionResult, runMailboxActions } from "./run-actions.ts";

/** Ein geöffnetes Postfach; die Umsetzung steht in imapflow.ts, Tests nehmen eine eigene */
export interface OpenMailbox {
  uidValidity: number;
  /** Nachrichten mit UID größer als afterUid; ankuendigen nennt vorher alle UIDs, auch die, die dann nicht kommen */
  messagesAfter(
    afterUid: number,
    ankuendigen?: (uids: number[]) => void,
  ): AsyncIterable<{ uid: number; raw: Uint8Array }>;
  /** Eine einzelne Mail; null: Der Server gibt sie nicht heraus */
  einzeln(uid: number): Promise<Uint8Array | null | "weg">;
  vorhandene(bisUid: number): Promise<number[]>;
  close(): Promise<void>;
  /** IMAP: Präfix, unter dem der Server persönliche Ordner führt (RFC 2342), etwa „INBOX.“ */
  praefix?: string;
  /** Alle Ordner des Kontos, für die Wahl des Zielordners */
  folder?(): Promise<Folder[]>;
  /** Für Quellen mit allen Ordnern: die Ordner mit Mails, und einen davon statt des bisherigen öffnen, nur lesend */
  alleOrdner?: { auflisten(): Promise<MailFolder[]>; oeffnen(pfad: string): Promise<{ uidValidity: number }> };
  /** Nur mit schreiben geöffnet: Aktionen nach dem Abholen (server/mail/run-actions.ts), je Mail über die UID */
  editor?: Bearbeiten;
  /** Nur mit schreiben geöffnet: eine archivierte Mail ablegen (server/mail/return-mail.ts) */
  ablage?: ImapStore;
}

export type { Bearbeiten };

/**
 * Ein Ordner des Kontos: id ist bei IMAP der volle Pfad, bei JMAP die Mailbox-ID; pfad zum Anzeigen; papierkorb, wenn
 * Verschieben dorthin wie Löschen gilt (trash-folders.ts)
 */
export type Folder = MailboxFolder;

export interface MailboxConnection {
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
  folder: string;
  /** IMAP mit OAuth (XOAUTH2) statt Passwort */
  accessToken?: string;
  /** Neues Refresh-Token, das loadMailboxConnection gespeichert hat; nur, damit es nie in einer Fehlermeldung landet */
  refreshToken?: string;
  /** Ordner zum Schreiben öffnen (Aktionen nach dem Abholen); sonst nur lesend */
  writable?: boolean;
}

/** Was ein Abruf neben dem Postfach braucht: HTTP für JMAP und OAuth (Tests geben eigenes), die OAuth-Apps */
export interface MailboxPollingOptions {
  fetchRequest?: JmapFetch;
  oauth?: OAuthConfig;
  /** Pause, wenn Google die Anfragen begrenzt (gmail.ts); für Tests */
  warten?: (ms: number) => Promise<unknown>;
  /** Wie lange ein Abruf je Postfach bei Google und JMAP am Stück läuft (mail-queue.ts); für Tests */
  abschnittMs?: number;
}

export type OpenImapMailbox = (connection: MailboxConnection) => Promise<OpenMailbox>;

export const MailboxSourceInput = z.object({
  name: z.string().trim().min(1).max(200),
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(993),
  tls: z.boolean().default(true),
  benutzer: z.string().trim().min(1).max(320),
  passwort: z.string().min(1).max(1000),
  ordner: z.string().trim().min(1).max(200).default("INBOX"),
  /** imap, oder jmap (Sitzung unter https://host:port/.well-known/jmap) */
  art: z.enum(["imap", "jmap"]).default("imap"),
});

/** Quelle ohne Chiffrat, für Antworten an die Oberfläche */
export type PublicMailboxSource = MailSource;
export const withoutCredentials = ({
  ciphertext: _,
  mailAngekommen: __,
  ...q
}: MailboxSourceRow): PublicMailboxSource => ({
  ...q,
  ablage: canWriteToMailbox(q),
});

export async function createMailboxSource(
  db: Database,
  key: Buffer,
  input: z.infer<typeof MailboxSourceInput>,
  actor: string,
) {
  const { passwort: password, ...rest } = input;
  const [created] = await withActor(db, actor, (tx) =>
    tx
      .insert(mailboxSourcesTable)
      .values({ ...rest, ciphertext: encrypt(key, Buffer.from(password)) })
      .returning(),
  );
  return withoutCredentials(created!);
}

/** Postfach mit OAuth: das Refresh-Token liegt verschlüsselt an der Stelle des Passworts */
export async function createOAuthMailboxSource(
  db: Database,
  key: Buffer,
  e: {
    name: string;
    folder: string;
    host: string;
    username: string;
    refreshToken: string;
    oauth: "microsoft" | "google";
  },
  actor: string,
) {
  const [created] = await withActor(db, actor, (tx) =>
    tx
      .insert(mailboxSourcesTable)
      .values({
        name: e.name,
        host: e.host,
        port: 993,
        tls: true,
        benutzer: e.username,
        ordner: e.folder,
        art: "imap",
        oauth: e.oauth,
        ciphertext: encrypt(key, Buffer.from(e.refreshToken)),
      })
      .returning(),
  );
  return withoutCredentials(created!);
}

export async function listMailboxSources(db: Database): Promise<PublicMailboxSource[]> {
  const missing = await missingMails(db);
  const zeilen = await db.select().from(mailboxSourcesTable).orderBy(mailboxSourcesTable.erstelltAm);
  return zeilen.map((q) => ({ ...withoutCredentials(q), refusedMails: missing.get(q.id) ?? 0 }));
}

/** Entfernt ein Postfach; "protokoll", wenn Aktionen im Postfach vorgemerkt oder protokolliert sind (append-only) */
export async function removeMailboxSource(
  db: Database,
  id: string,
  actor: string,
): Promise<"entfernt" | "unbekannt" | "protokoll"> {
  try {
    const [q] = await withActor(db, actor, (tx) =>
      tx.delete(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, id)).returning({ id: mailboxSourcesTable.id }),
    );
    return q ? "entfernt" : "unbekannt";
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === "23503") return "protokoll";
    throw err;
  }
}

/** „ohne-zugang“: Das Postfach gehörte zu einem entfernten Firmenzugang und lässt sich nicht mehr einschalten */
export async function setMailboxSourceActive(
  db: Database,
  id: string,
  active: boolean,
  actor: string,
): Promise<PublicMailboxSource | "ohne-zugang" | null> {
  return withActor(db, actor, async (tx) => {
    const [alt] = await tx.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, id)).for("update");
    if (!alt) return null;
    if (active && !alt.ciphertext && !alt.firmenpostfachId) return "ohne-zugang";
    const [q] = await tx
      .update(mailboxSourcesTable)
      .set({ aktiv: active })
      .where(eq(mailboxSourcesTable.id, id))
      .returning();
    return withoutCredentials(q!);
  });
}

export type MailboxPollResult = FetchResult;

type MailboxSourceRow = typeof mailboxSourcesTable.$inferSelect;

/** Das gespeicherte Geheimnis hinter einer Quelle: Passwort, Refresh-Token oder das der App eines Firmenzugangs */
async function geheimnisZu(db: Database, key: Buffer, q: MailboxSourceRow): Promise<string> {
  if (q.firmenpostfachId) return (await loadCompanyApp(db, key, q.firmenpostfachId)).app.clientSecret;
  // Deaktiviertes Postfach einer Firma, deren Zugang entfernt ist
  if (!q.ciphertext) throw new CompanyAccessError(NO_COMPANY_ACCESS);
  return decrypt(key, q.ciphertext).toString();
}

/**
 * Zugang zu einer Quelle mit entschlüsseltem Passwort; bei OAuth mit frischem Access-Token. Microsoft gibt dabei ein
 * neues Refresh-Token, das alte verfällt irgendwann; es wird gleich wieder verschlüsselt gespeichert.
 */
export async function loadMailboxConnection(
  db: Database,
  key: Buffer,
  q: MailboxSourceRow,
  actor: string,
  { fetchRequest: abfragen, oauth }: MailboxPollingOptions = {},
): Promise<MailboxConnection> {
  const connection = { host: q.host, port: q.port, tls: q.tls, username: q.benutzer, folder: q.ordner };
  if (!canWriteToMailbox(q)) throw new CompanyAccessError(GMAIL_READ_ONLY);
  if (q.firmenpostfachId) {
    const token = await microsoftMailToken((await loadCompanyApp(db, key, q.firmenpostfachId)).app, abfragen);
    return { ...connection, password: "", accessToken: token };
  }
  const secret = await geheimnisZu(db, key, q);
  if (!q.oauth) return { ...connection, password: secret };
  const app = oauth?.[q.oauth];
  if (!app) throw new Error(`OAuth für ${q.oauth} ist auf dem Server nicht eingerichtet`);
  const t = await refreshAccessToken(q.oauth, app, secret, abfragen);
  if (t.refreshToken)
    await withActor(db, actor, (tx) =>
      tx
        .update(mailboxSourcesTable)
        .set({ ciphertext: encrypt(key, Buffer.from(t.refreshToken!)) })
        .where(eq(mailboxSourcesTable.id, q.id)),
    );
  return { ...connection, password: "", accessToken: t.accessToken, refreshToken: t.refreshToken ?? undefined };
}

/** Akteur im Audit-Log für Abruf und Aktionen einer Quelle */
export const mailboxSourceActor = (q: Pick<MailboxSourceRow, "art" | "name">) => `system:${q.art}:${q.name}`;

/**
 * Holt neue Mails einer Quelle, höchstens einen Abruf je Quelle über alle Prozesse (poll-lease.ts): Läuft schon einer,
 * tut dieser Aufruf nichts und meldet laeuft. Ein deaktiviertes Postfach ruft er nicht ab (MailboxInactiveError). Die Sperre wird auch nach einem Fehler freigegeben.
 */
export async function pollMailbox(
  environment: DocumentEnvironment,
  key: Buffer,
  sourceId: string,
  openMailbox: OpenImapMailbox,
  options: MailboxPollingOptions = {},
): Promise<MailboxPollResult> {
  const { db } = environment;
  const lease = await acquirePollLease(db, sourceId);
  if (lease.state === "unbekannt") throw new Error("Quelle nicht gefunden");
  if (lease.state === "laeuft") return { neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null, laeuft: true };
  const { owner: leaseOwner } = lease;
  // Auch ein Lauf, der nur wartet (Öffnen, Token, leere JMAP-Seite), hält die Sperre
  const heartbeat = setInterval(
    () => void renewPollLease(db, sourceId, leaseOwner).catch(() => {}),
    LEASE_HEARTBEAT_MS,
  );
  heartbeat.unref();
  try {
    const result = await runMailboxPoll(environment, key, sourceId, openMailbox, options, leaseOwner);
    const refused = (await missingMails(db)).get(sourceId);
    return refused ? { ...result, refused } : result;
  } finally {
    clearInterval(heartbeat);
    // Scheitert das Freigeben, räumt die Frist der Sperre auf; das Ergebnis des Abrufs bleibt
    await releasePollLease(db, sourceId, leaseOwner).catch(() => {
      console.error(`Abruf der Quelle ${sourceId}: Die Sperre ließ sich nicht freigeben, die Frist räumt sie auf`);
    });
  }
}

/**
 * Holt neue Mails einer Quelle, jede für sich aufgenommen (fetch-folder.ts, all-folders.ts). Ein Fehler steht in letzter_fehler,
 * das Passwort nirgends im Klartext. Eine Aktion wird erst nach der Aufnahme vorgemerkt (queueMailboxAction).
 */
async function runMailboxPoll(
  environment: DocumentEnvironment,
  key: Buffer,
  sourceId: string,
  openMailbox: OpenImapMailbox,
  options: MailboxPollingOptions,
  leaseOwner: string,
): Promise<MailboxPollResult> {
  const { db } = environment;
  await assertActive(db, sourceId);
  const [q] = await db.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, sourceId));
  if (!q) throw new Error("Quelle nicht gefunden");
  const actor = mailboxSourceActor(q);
  const result: MailboxPollResult = { neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null };
  // Stand nur fortschreiben, solange das Postfach noch dort liegt, wo der Abruf begann, und dieser Lauf die Sperre hält
  const sourceUnchanged = and(
    sql`exists (select 1 from abruf_sperren where quelle_id = ${q.id} and inhaber = ${leaseOwner})`,
    eq(mailboxSourcesTable.id, q.id),
    eq(mailboxSourcesTable.host, q.host),
    eq(mailboxSourcesTable.port, q.port),
    eq(mailboxSourcesTable.benutzer, q.benutzer),
    eq(mailboxSourcesTable.ordner, q.ordner),
  );
  // Erst nach der Aufnahme (Transaktion festgeschrieben) vorgemerkt; scheitert die Aufnahme, gibt es keine Aktion
  const ingest = async (raw: Uint8Array, address: MailboxMessageAddress) => {
    // Hat ein anderer Abruf die Sperre übernommen, nimmt dieser nichts mehr auf. Ein Datenbankfehler trägt die Anweisung samt Parametern: nur ein fester Satz geht ins Ergebnis und ins Audit-Log
    const leaseHeld = await renewPollLease(db, q.id, leaseOwner).catch(() => {
      throw new Error("Die Sperre des Abrufs ließ sich nicht prüfen");
    });
    if (!leaseHeld) throw new Error("Ein anderer Abruf hat das Postfach übernommen");
    await assertActive(db, q.id);
    if (q.firmenpostfachId) await assertCompanyMailbox(db, q.id);
    // Aus dem Archiv zurückgelegt: Der Mailserver kann sie umgeschrieben haben, und keine Aktion darf sie wieder wegräumen
    const returned = await returnedMail(db, q, raw, address);
    if (returned?.archived) return void result.doppelt++;
    const { id, created, existingAttachments } = await ingestMail(environment, raw, "mail", actor);
    result.anhaengeVorhanden += existingAttachments;
    result[created ? "neu" : "doppelt"]++;
    if (q.aktion === "keine" || returned || isReturnFolder(address.folder, mailbox?.praefix)) return;
    // Was schon im Zielordner liegt, bekäme dort bei jedem Verschieben eine neue UID und käme endlos wieder
    if (q.aktion === "verschieben" && address.folder === q.aktionZiel) return;
    // Nach einem Wechsel der Adresse gelten UID und Benutzer nicht mehr: nichts vormerken, was dem alten Postfach gehörte.
    // Die Zeile bleibt bis zum Ende gesperrt (for share), ein gleichzeitiges Ändern (for update) wartet darauf.
    await withActor(db, actor, async (tx) => {
      const [matchingSource] = await tx
        .select({ id: mailboxSourcesTable.id })
        .from(mailboxSourcesTable)
        .where(sourceUnchanged)
        .for("share");
      if (matchingSource) await queueMailboxAction(tx, { sourceId: q.id, documentId: id, raw: raw, ...address });
    });
  };
  let mailbox: OpenMailbox | null = null;
  const secrets: string[] = [];
  try {
    // Das gespeicherte Geheimnis (Passwort oder Refresh-Token) gilt auch, wenn schon loadMailboxConnection scheitert
    secrets.push(await geheimnisZu(db, key, q));
    const standSetzen = (state: Partial<MailboxSourceRow>, mit?: (tx: Transaction) => Promise<unknown>) =>
      withActor(db, actor, async (tx) => {
        const [da] = await tx
          .update(mailboxSourcesTable)
          .set(state)
          .where(sourceUnchanged)
          .returning({ id: mailboxSourcesTable.id });
        if (da) await mit?.(tx);
      });
    const mitKennung = (raw: Uint8Array, jmapId: string) => ingest(raw, { folder: q.ordner, jmapId });
    const schritte = { aufnehmen: mitKennung, speichern: standSetzen };
    if (q.art === "gmail") {
      if (
        (await fetchGmailSource(db, q, secrets[0]!, schritte, { ...options, abfragen: options.fetchRequest })).unfertig
      )
        result.unfertig = true;
      return result;
    }
    const connection = await loadMailboxConnection(db, key, q, actor, options);
    secrets.push(connection.password, connection.accessToken ?? "", connection.refreshToken ?? "");
    if (q.art === "jmap") {
      if ((await fetchJmapSource(db, q, connection, schritte, options)).unfertig) result.unfertig = true;
      return result;
    }
    mailbox = await openMailbox(connection);
    const reopen = () => openMailbox(connection);
    if (q.alleOrdner)
      await fetchAllFolders({ db, q, inhaber: leaseOwner, geheimnisse: secrets, reopen }, mailbox, ingest);
    else {
      const ort = { quelleId: q.id, ordner: q.ordner, uidValidity: mailbox.uidValidity };
      await fetchFolder({ db, postfach: mailbox, ort, aufnehmen: ingest, speichern: standSetzen }, q);
    }
  } catch (err) {
    if (err instanceof MailboxInactiveError) result.deaktiviert = true;
    // Nie das Objekt, nie die Rohantwort des Servers: bei erkanntem Grund ein fester Satz
    else result.fehler = describePollError(err, secrets);
  } finally {
    await mailbox?.close().catch(() => {});
    await withActor(db, actor, (tx) =>
      tx
        .update(mailboxSourcesTable)
        .set({
          letzterAbruf: new Date(),
          letzterFehler: result.fehler,
          abrufUnfertig: result.unfertig ?? false,
          mailAngekommen: q.mailAngekommen || result.neu + result.doppelt > 0,
          ...(result.fehler || result.deaktiviert ? {} : { letzterErfolg: new Date() }),
        })
        .where(sourceUnchanged),
    );
  }
  return result;
}

/**
 * Ruft alle aktiven Quellen nacheinander ab; danach die fälligen Aktionen im Postfach. Scheitert eine Quelle ganz (etwa
 * weil sie inzwischen entfernt ist), kommen die übrigen trotzdem dran; eine inzwischen deaktivierte lässt er aus.
 */
export async function pollAllMailboxes(
  environment: DocumentEnvironment,
  key: Buffer,
  openMailbox: OpenImapMailbox,
  options: MailboxPollingOptions = {},
) {
  const activeSources = (await listMailboxSources(environment.db)).filter((q) => q.aktiv);
  const results: Record<string, MailboxPollResult & { aktionen: MailboxActionResult }> = {};
  for (const q of activeSources) {
    try {
      const pollResult = await pollMailbox(environment, key, q.id, openMailbox, options);
      const actionResults = await runMailboxActions(environment, key, q.id, openMailbox, options);
      results[q.name] = { ...pollResult, aktionen: actionResults };
    } catch (err) {
      if (err instanceof MailboxInactiveError) continue;
      console.error(`Abruf der Quelle ${q.id} abgebrochen: ${describePollError(err, [])}`);
    }
  }
  return results;
}
