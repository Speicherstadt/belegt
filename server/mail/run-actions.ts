import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { isReturnFolder, RETURN_FOLDER } from "../../shared/api/documents.ts";
import { withActor } from "../db/actor.ts";
import {
  documentsTable,
  emailsTable,
  mailboxActionsTable,
  mailboxMessagesTable,
  mailboxSourcesTable,
} from "../db/schema.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import type { MailboxMessageAddress } from "./actions.ts";
import { isEmptyMail } from "./empty-mail.ts";
import { createJmapEditor } from "./jmap.ts";
import { assertActive, MailboxInactiveError } from "./mailbox-active.ts";
import {
  type Folder,
  loadMailboxConnection,
  type MailboxConnection,
  type MailboxPollingOptions,
  mailboxSourceActor,
  type OpenImapMailbox,
} from "./polling.ts";
import { returnedMail, wasReturned } from "./returned-mails.ts";

/** Aktionen an einer Mail im geöffneten Ordner; jede wirft, wenn der Server sie ablehnt */
export interface Bearbeiten {
  gibtEs(uid: number): Promise<boolean>;
  /** Rohdaten der Mail, null, wenn es die UID im Ordner nicht mehr gibt */
  roh(uid: number): Promise<Uint8Array | null>;
  flagge(uid: number, flagge: "\\Seen" | "\\Flagged"): Promise<void>;
  verschieben(uid: number, ziel: string): Promise<void>;
  loeschen(uid: number): Promise<void>;
}

/*
 * Führt die Aktionen nach dem Abholen aus (Einstellung in actions.ts). Wie bei Paperless-ngx (src/paperless_mail/
 * mail.py, apply_mail_action als Abschluss nach der Aufnahme) läuft eine Aktion nur für eine Mail, die im Archiv liegt;
 * hier wird das vor jeder Aktion erneut geprüft: Dokument als Mail in der Datenbank, Datei aus dem Speicher gelesen und
 * ihr SHA-256 gleich. Löschen zusätzlich nur mit Bestätigung, nach der Wartezeit und, wenn verlangt, erst mit Sperre im
 * Bucket; vorher wird die Mail aus dem Postfach geholt und ihr Hash verglichen. Jedes Ergebnis steht im Protokoll
 * (postfach_aktionen, wächst nur an); ein Fehler wird höchstens MAX_ATTEMPTS-mal wiederholt.
 */

type MailboxSourceRow = typeof mailboxSourcesTable.$inferSelect;
type QueuedMail = typeof mailboxMessagesTable.$inferSelect;
type ActionOutcome = "ausgefuehrt" | "entfallen" | "fehler";

export const MAX_ATTEMPTS = 5;
/** Abstand nach dem n-ten Fehler: 15 Minuten, dann jeweils doppelt so lang */
const retryDelay = (attempts: number) => 15 * 60_000 * 2 ** (attempts - 1);
const BATCH_SIZE = 200;

export interface MailboxActionResult {
  ausgefuehrt: number;
  entfallen: number;
  fehler: number;
}

/** Eine Aktion an einer Mail im Postfach; IMAP und JMAP setzen sie um (imapAdapter, jmapAdapter) */
interface MailboxActionAdapter {
  /** IMAP: Präfix, unter dem der Server persönliche Ordner führt */
  folderPrefix?: string;
  /** Grund, aus dem der Eintrag in diesem Postfach nicht mehr adressierbar ist (UIDVALIDITY) */
  invalidAddressReason(e: QueuedMail): string | null;
  /** Der Zielordner, IMAP über den Pfad, JMAP über die Mailbox-ID; null, wenn es ihn nicht gibt */
  targetFolder(id: string): Promise<Folder | null>;
  exists(e: QueuedMail): Promise<boolean>;
  raw(e: QueuedMail): Promise<Uint8Array | null>;
  markRead(e: QueuedMail): Promise<void>;
  flag(e: QueuedMail): Promise<void>;
  move(e: QueuedMail, target: string): Promise<void>;
  delete(e: QueuedMail): Promise<void>;
  close(): Promise<void>;
}

/** Löschen, oder Verschieben in einen Papierkorb (trash-folders.ts): Bestätigung, Wartezeit, Sperre, Hash-Vergleich */
export const requiresDeletionChecks = (q: Pick<MailboxSourceRow, "aktion" | "aktionZielPapierkorb">) =>
  q.aktion === "loeschen" || (q.aktion === "verschieben" && q.aktionZielPapierkorb);

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

/** Fällige Einträge: offen, Wiederholung erreicht; Löschen erst nach der Wartezeit und gegebenenfalls mit Sperre */
async function loadDueMessages({ db }: DocumentEnvironment, q: MailboxSourceRow, now: Date) {
  const requiresDeletion = requiresDeletionChecks(q);
  return db
    .select()
    .from(mailboxMessagesTable)
    .where(
      and(
        eq(mailboxMessagesTable.quelleId, q.id),
        eq(mailboxMessagesTable.status, "offen"),
        lte(mailboxMessagesTable.naechsterVersuch, now),
        requiresDeletion
          ? lte(mailboxMessagesTable.archiviertAm, new Date(now.getTime() - q.loeschenWarteStunden * 3_600_000))
          : undefined,
        requiresDeletion && q.loeschenNachSperre
          ? sql`exists (select 1 from objektsperren o where o.sha256 = ${mailboxMessagesTable.sha256}
                         and o.bis >= (${now.toISOString()}::timestamptz at time zone 'Europe/Berlin')::date)`
          : undefined,
      ),
    )
    .orderBy(asc(mailboxMessagesTable.erstelltAm), asc(mailboxMessagesTable.id))
    .limit(BATCH_SIZE);
}

/**
 * Liegt die Mail nachweislich im Archiv? Dokument als Mail mit diesem Hash, nicht gelöscht, Datei gelesen und Hash
 * gleich. Nach einer bestätigten Löschung bleibt die Zeile in dokumente als Nachweis, und die Datei kann noch im
 * Speicher liegen (Entfernen gescheitert oder nachgeholt, server/deletion/deletion.ts); im Archiv ist die Mail nicht.
 */
async function verifyArchivedMail({ db, speicher }: DocumentEnvironment, e: QueuedMail): Promise<Uint8Array> {
  const [d] = await db
    .select({ sha256: documentsTable.sha256 })
    .from(documentsTable)
    .innerJoin(emailsTable, eq(emailsTable.dokumentId, documentsTable.id))
    .where(
      and(
        eq(documentsTable.id, e.dokumentId),
        sql`not exists (select 1 from loeschungen l where l.dokument_id = ${documentsTable.id} and l.bestaetigt_am is not null)`,
      ),
    );
  if (!d || d.sha256 !== e.sha256) throw new Error("Die Mail liegt nicht im Archiv");
  const bytes = await speicher.laden(e.sha256).catch((err) => {
    throw new Error(`Original im Speicher nicht lesbar: ${errorMessage(err)}`);
  });
  if (sha256Of(bytes) !== e.sha256) throw new Error("Original im Speicher weicht vom Hash ab");
  // Aus der Zeit, als Belegt auch leer gelieferte Mails archivierte: Gesichert ist damit nichts
  if (isEmptyMail(bytes)) throw new Error("Das Original im Archiv ist leer; die Mail im Postfach bleibt, wie sie ist");
  return new Uint8Array(bytes);
}

const addressOf = (e: QueuedMail): MailboxMessageAddress => ({
  folder: e.ordner,
  ...(e.jmapId ? { jmapId: e.jmapId } : { uidValidity: e.uidValidity!, uid: e.uid! }),
});

/** Protokolliert ein Ergebnis und schreibt den Eintrag fort, in einer Transaktion */
async function recordActionOutcome(
  { db }: DocumentEnvironment,
  actor: string,
  q: MailboxSourceRow,
  e: QueuedMail,
  result: ActionOutcome,
  { message = null, finalFailure = false, now }: { message?: string | null; finalFailure?: boolean; now: Date },
) {
  const attempts = e.versuche + (result === "fehler" ? 1 : 0);
  const status =
    result === "ausgefuehrt"
      ? "erledigt"
      : result === "entfallen"
        ? "entfallen"
        : finalFailure || attempts >= MAX_ATTEMPTS
          ? "fehlgeschlagen"
          : "offen";
  await withActor(db, actor, async (tx) => {
    await tx.insert(mailboxActionsTable).values({
      postfachMailId: e.id,
      quelleId: q.id,
      dokumentId: e.dokumentId,
      aktion: q.aktion,
      ziel: q.aktion === "verschieben" ? (q.aktionZielPfad ?? q.aktionZiel) : null,
      ordner: e.ordner,
      uidValidity: e.uidValidity,
      uid: e.uid,
      jmapId: e.jmapId,
      ergebnis: result,
      meldung: message,
    });
    await tx
      .update(mailboxMessagesTable)
      .set({
        status,
        versuche: attempts,
        letzterFehler: result === "fehler" ? message : e.letzterFehler,
        naechsterVersuch: status === "offen" ? new Date(now.getTime() + retryDelay(attempts)) : e.naechsterVersuch,
      })
      .where(and(eq(mailboxMessagesTable.id, e.id), eq(mailboxMessagesTable.status, "offen")));
  });
}

/**
 * Wirft, wenn das Postfach inzwischen deaktiviert oder entfernt ist oder sein Zugang oder seine Aktion geändert wurde:
 * Dieser Lauf arbeitet mit dem Stand von seinem Anfang. Was offen ist, bleibt vorgemerkt, der nächste gilt nach der neuen
 */
async function assertUnchanged({ db }: DocumentEnvironment, q: MailboxSourceRow): Promise<void> {
  await assertActive(db, q.id);
  const [now] = await db.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, q.id));
  const settings = (r: MailboxSourceRow) =>
    JSON.stringify([
      [r.host, r.port, r.benutzer, r.aktion, r.aktionZiel, r.aktionZielPapierkorb],
      [r.loeschenBestaetigtAm, r.loeschenWarteStunden, r.loeschenNachSperre],
    ]);
  if (!now || settings(now) !== settings(q)) throw new MailboxInactiveError("Die Aktion wurde geändert");
}

/** Führt die Aktion an den geprüften Einträgen aus; ein Fehler betrifft nur seinen Eintrag */
async function applyActions(
  a: MailboxActionAdapter,
  q: MailboxSourceRow,
  entries: QueuedMail[],
  record: (e: QueuedMail, result: ActionOutcome, message?: string | null, finalFailure?: boolean) => Promise<void>,
  /** Wirft, wenn die Aktion so nicht mehr gilt (assertUnchanged) */
  checkUnchanged: () => Promise<void>,
) {
  // Wie Paperless-ngx (_handle_mail_rule): beim Verschieben zuerst prüfen, ob es den Zielordner gibt
  if (q.aktion === "verschieben") {
    const target = await a.targetFolder(q.aktionZiel!);
    const name = q.aktionZielPfad ?? q.aktionZiel;
    const reason = !target
      ? `Zielordner „${name}“ gibt es nicht`
      : target.papierkorb && !requiresDeletionChecks(q)
        ? `Zielordner „${name}“ ist ein Papierkorb; Verschieben dorthin muss wie Löschen bestätigt werden`
        : null;
    if (reason) {
      for (const e of entries) await record(e, "fehler", reason);
      return;
    }
  }
  for (const e of entries) {
    await checkUnchanged();
    const reason = a.invalidAddressReason(e);
    if (reason) {
      await record(e, "entfallen", reason);
      continue;
    }
    try {
      if (requiresDeletionChecks(q)) {
        // Gelöscht (oder in den Papierkorb gelegt) wird nur, was Byte für Byte dem Original im Archiv entspricht
        const raw = await a.raw(e);
        if (!raw) {
          await record(e, "entfallen", "Die Mail liegt nicht mehr im Ordner");
          continue;
        }
        if (sha256Of(raw) !== e.sha256) {
          await record(e, "fehler", "Die Mail im Postfach weicht vom Original im Archiv ab; nicht gelöscht", true);
          continue;
        }
        // Das Holen kann dauern; abgeschaltet heißt sofort
        await checkUnchanged();
        if (q.aktion === "loeschen") await a.delete(e);
        else await a.move(e, q.aktionZiel!);
      } else {
        if (!(await a.exists(e))) {
          await record(e, "entfallen", "Die Mail liegt nicht mehr im Ordner");
          continue;
        }
        if (q.aktion === "gelesen") await a.markRead(e);
        else if (q.aktion === "markieren") await a.flag(e);
        else if (q.aktion === "verschieben") await a.move(e, q.aktionZiel!);
      }
      await record(e, "ausgefuehrt");
    } catch (err) {
      if (err instanceof MailboxInactiveError) throw err;
      await record(e, "fehler", errorMessage(err));
    }
  }
}

async function imapAdapter(openMailbox: OpenImapMailbox, connection: MailboxConnection): Promise<MailboxActionAdapter> {
  const mailbox = await openMailbox({ ...connection, writable: true });
  const b = mailbox.editor;
  if (!b) {
    await mailbox.close().catch(() => {});
    throw new Error("Das Postfach lässt sich nicht zum Schreiben öffnen");
  }
  return {
    folderPrefix: mailbox.praefix,
    // UIDs gelten nur zusammen mit UIDVALIDITY (RFC 3501, 2.3.1.1); nach einem Wechsel ordnet der nächste Abruf die
    // Mail neu zu, als doppelt erkannt
    invalidAddressReason: (e) =>
      e.uidValidity === mailbox.uidValidity
        ? null
        : "UIDVALIDITY des Ordners hat sich geändert; der nächste Abruf ordnet die Mail neu zu",
    targetFolder: async (id) => (await mailbox.folder?.())?.find((o) => o.id === id) ?? null,
    exists: (e) => b.gibtEs(e.uid!),
    raw: (e) => b.roh(e.uid!),
    markRead: (e) => b.flagge(e.uid!, "\\Seen"),
    flag: (e) => b.flagge(e.uid!, "\\Flagged"),
    move: (e, target) => b.verschieben(e.uid!, target),
    delete: (e) => b.loeschen(e.uid!),
    close: () => mailbox.close(),
  };
}

async function jmapAdapter(
  connection: MailboxConnection,
  fetchRequest: MailboxPollingOptions["fetchRequest"],
): Promise<MailboxActionAdapter> {
  const j = await createJmapEditor(connection, fetchRequest);
  return {
    invalidAddressReason: (e) => (e.jmapId ? null : "Keine Email-ID"),
    targetFolder: async (id) => j.ziel(id),
    exists: (e) => j.gibtEs(e.jmapId!),
    raw: (e) => j.roh(e.jmapId!),
    markRead: (e) => j.schluesselwort(e.jmapId!, "$seen"),
    flag: (e) => j.schluesselwort(e.jmapId!, "$flagged"),
    move: (e, target) => j.verschieben(e.jmapId!, target),
    delete: (e) => j.loeschen(e.jmapId!),
    close: async () => {},
  };
}

/**
 * Führt die fälligen Aktionen einer Quelle aus. Ohne fällige Einträge baut es keine Verbindung auf. Ist die Aktion
 * abgeschaltet, entfällt, was noch offen war; eine Verbindung, die nicht zustande kommt oder abbricht, zählt als Fehler
 * der betroffenen Einträge.
 */
export async function runMailboxActions(
  environment: DocumentEnvironment,
  key: Buffer,
  sourceId: string,
  openMailbox: OpenImapMailbox,
  { now = new Date(), ...options }: MailboxPollingOptions & { now?: Date } = {},
): Promise<MailboxActionResult> {
  const result: MailboxActionResult = { ausgefuehrt: 0, entfallen: 0, fehler: 0 };
  const [q] = await environment.db.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, sourceId));
  if (!q?.aktiv) return result;
  const actor = mailboxSourceActor(q);
  const processed = new Set<string>();
  const record = async (e: QueuedMail, outcome: ActionOutcome, message: string | null = null, finalFailure = false) => {
    await recordActionOutcome(environment, actor, q, e, outcome, { message, finalFailure, now });
    processed.add(e.id);
    result[outcome]++;
  };

  if (q.aktion === "keine") {
    const pending = await environment.db
      .select()
      .from(mailboxMessagesTable)
      .where(and(eq(mailboxMessagesTable.quelleId, q.id), eq(mailboxMessagesTable.status, "offen")))
      .limit(BATCH_SIZE);
    for (const e of pending) await record(e, "entfallen", "Keine Aktion mehr eingestellt");
    return result;
  }
  // Die Datenbank lässt Löschen ohne Bestätigung nicht zu (quellen_loeschen_bestaetigt); hier noch einmal
  if (requiresDeletionChecks(q) && !q.loeschenBestaetigtAm) return result;

  const verified: QueuedMail[] = [];
  const RETURNED = "Die Mail wurde aus dem Archiv in ein Postfach zurückgelegt; keine Aktion mehr";
  for (const e of await loadDueMessages(environment, q, now)) {
    if (await wasReturned(environment.db, e.dokumentId)) {
      await record(e, "entfallen", RETURNED);
      continue;
    }
    try {
      const raw = await verifyArchivedMail(environment, e);
      // Vorgemerkt, bevor eine andere Fassung derselben Mail zurückging: Der Server kann beide für eine halten
      if (await returnedMail(environment.db, q, raw, addressOf(e))) await record(e, "entfallen", RETURNED);
      else verified.push(e);
    } catch (err) {
      await record(e, "fehler", errorMessage(err));
    }
  }
  // Je Ordner eine Verbindung: Die UID gilt in dem Ordner, aus dem die Mail abgeholt wurde
  const byFolder = new Map<string, QueuedMail[]>();
  for (const e of verified) byFolder.set(e.ordner, [...(byFolder.get(e.ordner) ?? []), e]);
  for (const [folder, entries] of byFolder) {
    let adapter: MailboxActionAdapter | null = null;
    try {
      const connection = { ...(await loadMailboxConnection(environment.db, key, q, actor, options)), folder };
      adapter =
        q.art === "jmap"
          ? await jmapAdapter(connection, options.fetchRequest)
          : await imapAdapter(openMailbox, connection);
      if (isReturnFolder(folder, adapter.folderPrefix)) {
        for (const e of entries) await record(e, "entfallen", `In „${RETURN_FOLDER}“ führt Belegt keine Aktion aus`);
        continue;
      }
      await applyActions(adapter, q, entries, record, () => assertUnchanged(environment, q));
    } catch (err) {
      if (err instanceof MailboxInactiveError) return result;
      for (const e of entries) if (!processed.has(e.id)) await record(e, "fehler", errorMessage(err));
    } finally {
      await adapter?.close().catch(() => {});
    }
  }
  return result;
}
