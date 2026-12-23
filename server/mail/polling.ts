import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { FetchResult, MailboxFolder, MailSource } from "../../shared/api/operations.ts";
import { entschluesseln, verschluesseln } from "../crypto.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { quellen } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { type Adresse, vormerken } from "./aktionen.ts";
import { type AktionenErgebnis, aktionenAusfuehren } from "./aktionen-ausfuehren.ts";
import { mailAufnehmen } from "./import.ts";
import { type JmapFetch, pollJmap } from "./jmap.ts";
import { accessToken, type OAuthKonfig } from "./oauth.ts";
import { acquirePollLease, LEASE_HEARTBEAT_MS, releasePollLease, renewPollLease } from "./poll-lease.ts";
import { abrufFehler } from "./pruefen.ts";

/** Ein geöffnetes Postfach; die Umsetzung mit imapflow steht in imapflow.ts, Tests nehmen eine eigene */
export interface OpenMailbox {
  uidValidity: number;
  /** Nachrichten mit UID größer als afterUid, aufsteigend */
  messagesAfter(afterUid: number): AsyncIterable<{ uid: number; raw: Uint8Array }>;
  close(): Promise<void>;
  /** Alle Ordner des Kontos, für die Wahl des Zielordners */
  folder?(): Promise<Folder[]>;
  /** Nur mit schreiben geöffnet: Aktionen nach dem Abholen (server/mail/aktionen-ausfuehren.ts), je Mail über die UID */
  editor?: MailboxEditor;
}

/**
 * Ein Ordner des Kontos: id ist bei IMAP der volle Pfad, bei JMAP die Mailbox-ID; pfad zum Anzeigen; papierkorb, wenn
 * Verschieben dorthin wie Löschen gilt (papierkorb.ts)
 */
export type Folder = MailboxFolder;

/** Aktionen an einer Mail im geöffneten Ordner; jede wirft, wenn der Server sie ablehnt */
export interface MailboxEditor {
  exists(uid: number): Promise<boolean>;
  /** Rohdaten der Mail, null, wenn es die UID im Ordner nicht mehr gibt */
  raw(uid: number): Promise<Uint8Array | null>;
  flag(uid: number, flagge: "\\Seen" | "\\Flagged"): Promise<void>;
  move(uid: number, ziel: string): Promise<void>;
  delete(uid: number): Promise<void>;
}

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
  oauth?: OAuthKonfig;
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
export const withoutCredentials = ({ ciphertext: _, ...q }: typeof quellen.$inferSelect): PublicMailboxSource => q;

export async function createMailboxSource(
  db: Datenbank,
  key: Buffer,
  input: z.infer<typeof MailboxSourceInput>,
  actor: string,
) {
  const { passwort: password, ...rest } = input;
  const [created] = await mitAkteur(db, actor, (tx) =>
    tx
      .insert(quellen)
      .values({ ...rest, ciphertext: verschluesseln(key, Buffer.from(password)) })
      .returning(),
  );
  return withoutCredentials(created!);
}

/** Postfach mit OAuth: das Refresh-Token liegt verschlüsselt an der Stelle des Passworts */
export async function createOAuthMailboxSource(
  db: Datenbank,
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
  const [created] = await mitAkteur(db, actor, (tx) =>
    tx
      .insert(quellen)
      .values({
        name: e.name,
        host: e.host,
        port: 993,
        tls: true,
        benutzer: e.username,
        ordner: e.folder,
        art: "imap",
        oauth: e.oauth,
        ciphertext: verschluesseln(key, Buffer.from(e.refreshToken)),
      })
      .returning(),
  );
  return withoutCredentials(created!);
}

export async function listMailboxSources(db: Datenbank): Promise<PublicMailboxSource[]> {
  return (await db.select().from(quellen).orderBy(quellen.erstelltAm)).map(withoutCredentials);
}

/** Entfernt ein Postfach; "protokoll", wenn Aktionen im Postfach vorgemerkt oder protokolliert sind (append-only) */
export async function removeMailboxSource(
  db: Datenbank,
  id: string,
  actor: string,
): Promise<"entfernt" | "unbekannt" | "protokoll"> {
  try {
    const [q] = await mitAkteur(db, actor, (tx) =>
      tx.delete(quellen).where(eq(quellen.id, id)).returning({ id: quellen.id }),
    );
    return q ? "entfernt" : "unbekannt";
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === "23503") return "protokoll";
    throw err;
  }
}

export async function setMailboxSourceActive(db: Datenbank, id: string, active: boolean, actor: string) {
  const [q] = await mitAkteur(db, actor, (tx) =>
    tx.update(quellen).set({ aktiv: active }).where(eq(quellen.id, id)).returning(),
  );
  return q ? withoutCredentials(q) : null;
}

export type MailboxPollResult = FetchResult;

type MailboxSourceRow = typeof quellen.$inferSelect;

/**
 * Zugang zu einer Quelle mit entschlüsseltem Passwort; bei OAuth mit frischem Access-Token. Microsoft gibt dabei ein
 * neues Refresh-Token, das alte verfällt irgendwann; es wird gleich wieder verschlüsselt gespeichert.
 */
export async function loadMailboxConnection(
  db: Datenbank,
  key: Buffer,
  q: MailboxSourceRow,
  actor: string,
  { fetchRequest: abfragen, oauth }: MailboxPollingOptions = {},
): Promise<MailboxConnection> {
  const secret = entschluesseln(key, q.ciphertext).toString();
  const connection = { host: q.host, port: q.port, tls: q.tls, username: q.benutzer, folder: q.ordner };
  if (!q.oauth) return { ...connection, password: secret };
  const app = oauth?.[q.oauth];
  if (!app) throw new Error(`OAuth für ${q.oauth} ist auf dem Server nicht eingerichtet`);
  const t = await accessToken(q.oauth, app, secret, abfragen);
  if (t.refreshToken)
    await mitAkteur(db, actor, (tx) =>
      tx
        .update(quellen)
        .set({ ciphertext: verschluesseln(key, Buffer.from(t.refreshToken!)) })
        .where(eq(quellen.id, q.id)),
    );
  return { ...connection, password: "", accessToken: t.accessToken, refreshToken: t.refreshToken ?? undefined };
}

/** Akteur im Audit-Log für Abruf und Aktionen einer Quelle */
export const mailboxSourceActor = (q: Pick<MailboxSourceRow, "art" | "name">) => `system:${q.art}:${q.name}`;

/**
 * Holt neue Mails einer Quelle, höchstens einen Abruf je Quelle über alle Prozesse (poll-lease.ts): Läuft schon einer,
 * tut dieser Aufruf nichts und meldet laeuft. Die Sperre wird auch nach einem Fehler freigegeben.
 */
export async function pollMailbox(
  environment: Umgebung,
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
    return await runMailboxPoll(environment, key, sourceId, openMailbox, options, leaseOwner);
  } finally {
    clearInterval(heartbeat);
    // Scheitert das Freigeben, räumt die Frist der Sperre auf; das Ergebnis des Abrufs bleibt
    await releasePollLease(db, sourceId, leaseOwner).catch(() => {
      console.error(`Abruf der Quelle ${sourceId}: Die Sperre ließ sich nicht freigeben, die Frist räumt sie auf`);
    });
  }
}

/**
 * Holt neue Mails einer Quelle: jede für sich aufgenommen, letzte_uid nach jeder Mail fortgeschrieben, damit ein Abbruch
 * nichts doppelt holt und nichts auslässt. Ein Fehler steht in letzter_fehler; das Passwort steht nirgends im Klartext.
 * Ist eine Aktion eingestellt, kommt jede Mail erst nach ihrer Aufnahme in die Warteschlange (vormerken).
 */
async function runMailboxPoll(
  environment: Umgebung,
  key: Buffer,
  sourceId: string,
  openMailbox: OpenImapMailbox,
  options: MailboxPollingOptions,
  leaseOwner: string,
): Promise<MailboxPollResult> {
  const { db } = environment;
  const [q] = await db.select().from(quellen).where(eq(quellen.id, sourceId));
  if (!q) throw new Error("Quelle nicht gefunden");
  const actor = mailboxSourceActor(q);
  const result: MailboxPollResult = { neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null };
  // Stand nur fortschreiben, solange das Postfach noch dort liegt, wo der Abruf begann (sonst hat ein Ändern ihn zurückgesetzt)
  // und dieser Lauf die Sperre hält (sonst schreibt ein verdrängter Lauf über den Stand des anderen)
  const sourceUnchanged = and(
    sql`exists (select 1 from abruf_sperren where quelle_id = ${q.id} and inhaber = ${leaseOwner})`,
    eq(quellen.id, q.id),
    eq(quellen.host, q.host),
    eq(quellen.port, q.port),
    eq(quellen.benutzer, q.benutzer),
    eq(quellen.ordner, q.ordner),
  );
  // Erst nach der Aufnahme (Transaktion festgeschrieben) vorgemerkt; scheitert die Aufnahme, gibt es keine Aktion
  const ingest = async (raw: Uint8Array, address: Adresse) => {
    // Hat ein anderer Abruf die Sperre übernommen, nimmt dieser nichts mehr auf
    // Ein Datenbankfehler hier trägt die Anweisung samt Parametern: nur ein fester Satz geht ins Ergebnis und ins Audit-Log
    const leaseHeld = await renewPollLease(db, q.id, leaseOwner).catch(() => {
      throw new Error("Die Sperre des Abrufs ließ sich nicht prüfen");
    });
    if (!leaseHeld) throw new Error("Ein anderer Abruf hat das Postfach übernommen");
    const { id, neu: created, anhaengeVorhanden } = await mailAufnehmen(environment, raw, "mail", actor);
    result.anhaengeVorhanden += anhaengeVorhanden;
    if (created) result.neu++;
    else result.doppelt++;
    if (q.aktion === "keine") return;
    // Nach einem Wechsel der Adresse gelten UID und Benutzer nicht mehr: nichts vormerken, was dem alten Postfach gehörte.
    // Die Zeile bleibt bis zum Ende gesperrt (for share), ein gleichzeitiges Ändern (for update) wartet darauf.
    await mitAkteur(db, actor, async (tx) => {
      const [matchingSource] = await tx.select({ id: quellen.id }).from(quellen).where(sourceUnchanged).for("share");
      if (matchingSource) await vormerken(tx, { quelleId: q.id, dokumentId: id, roh: raw, ...address });
    });
  };
  let mailbox: OpenMailbox | null = null;
  let secrets: string[] = [];
  try {
    // Das gespeicherte Geheimnis (Passwort oder Refresh-Token) gilt auch, wenn schon loadMailboxConnection scheitert
    secrets = [entschluesseln(key, q.ciphertext).toString()];
    const connection = await loadMailboxConnection(db, key, q, actor, options);
    secrets.push(connection.password, connection.accessToken ?? "", connection.refreshToken ?? "");
    if (q.art === "jmap") {
      const state = await pollJmap(
        connection,
        q.jmapStand,
        (raw, jmapId) => ingest(raw, { ordner: q.ordner, jmapId }),
        options.fetchRequest,
      );
      await mitAkteur(db, actor, (tx) => tx.update(quellen).set({ jmapStand: state }).where(sourceUnchanged));
      return result;
    }
    mailbox = await openMailbox(connection);
    const uidValidity = mailbox.uidValidity;
    let lastUid = q.uidValidity === uidValidity ? q.letzteUid : 0;
    if (lastUid !== q.letzteUid || q.uidValidity !== uidValidity) {
      await mitAkteur(db, actor, (tx) => tx.update(quellen).set({ letzteUid: 0, uidValidity }).where(sourceUnchanged));
    }
    for await (const message of mailbox.messagesAfter(lastUid)) {
      await ingest(message.raw, { ordner: q.ordner, uidValidity, uid: message.uid });
      lastUid = Math.max(lastUid, message.uid);
      await mitAkteur(db, actor, (tx) => tx.update(quellen).set({ letzteUid: lastUid }).where(sourceUnchanged));
    }
  } catch (err) {
    // Nie das Objekt, nie die Rohantwort des Servers: bei erkanntem Grund ein fester Satz
    result.fehler = abrufFehler(err, secrets);
  } finally {
    await mailbox?.close().catch(() => {});
    await mitAkteur(db, actor, (tx) =>
      tx
        .update(quellen)
        .set({
          letzterAbruf: new Date(),
          letzterFehler: result.fehler,
          ...(result.fehler ? {} : { letzterErfolg: new Date() }),
        })
        .where(sourceUnchanged),
    );
  }
  return result;
}

/** Ruft alle aktiven Quellen nacheinander ab; danach die fälligen Aktionen im Postfach */
export async function pollAllMailboxes(
  environment: Umgebung,
  key: Buffer,
  openMailbox: OpenImapMailbox,
  options: MailboxPollingOptions = {},
) {
  const activeSources = (await listMailboxSources(environment.db)).filter((q) => q.aktiv);
  const results: Record<string, MailboxPollResult & { aktionen: AktionenErgebnis }> = {};
  for (const q of activeSources) {
    const pollResult = await pollMailbox(environment, key, q.id, openMailbox, options);
    const actionResults = await aktionenAusfuehren(environment, key, q.id, openMailbox, options);
    results[q.name] = { ...pollResult, aktionen: actionResults };
  }
  return results;
}
