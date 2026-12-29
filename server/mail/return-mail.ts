import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { ACCESS_NOT_LOGGED } from "../../shared/access-log.ts";
import { type MailReturn, RETURN_FOLDER, sameFolderName } from "../../shared/api/documents.ts";
import { canWriteToMailbox } from "../../shared/mailbox-kinds.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { emailsTable, mailboxSourcesTable } from "../db/schema.ts";
import { returnedMails } from "../db/schema-mail.ts";
import { fuerDokument } from "../deletion/deletion.ts";
import { type DocumentEnvironment, loadDocument } from "../documents/documents.ts";
import { listFetchedFolders } from "./all-folders.ts";
import { hidesBcc } from "./bcc.ts";
import { classifyMailboxError, REASON_MESSAGES, sanitizeMailboxError } from "./check-connection.ts";
import { CompanyAccessError } from "./company-access-error.ts";
import { journalReportOf } from "./deliveries.ts";
import { openJmapStore } from "./jmap-store.ts";
import { readJournalReport } from "./journal-report.ts";
import { assertActive, MailboxInactiveError } from "./mailbox-active.ts";
import { type MailboxStore, openImapStore, type StoredAddress } from "./mailbox-store.ts";
import { type MailToPlace, placeMail } from "./place-mail.ts";
import {
  type Folder,
  loadMailboxConnection,
  type MailboxConnection,
  type MailboxPollingOptions,
  type OpenImapMailbox,
} from "./polling.ts";
import { withReturnLock } from "./return-lock.ts";
import { sameMailbox } from "./returned-mails.ts";

/*
 * Legt eine archivierte Mail in ein eingerichtetes Postfach zurück (docs/mail-aktionen.md). Der Versuch steht im Protokoll
 * (zurueckgelegte_mails), bevor etwas ins Postfach geht: Bricht er ab, wissen Abruf und Aktionen trotzdem von der Mail
 * (returned-mails.ts), und der nächste Versuch findet sie im Ordner, statt sie noch einmal abzulegen.
 */

export const MailReturnInput = z.object({
  quelleId: z.uuid(),
  /** IMAP: voller Pfad, JMAP: Mailbox-ID (GET /api/quellen/:id/ordner); fehlt er, „Aus dem Archiv“ */
  ordner: z.string().min(1).max(1000).nullish(),
  /** Die Person weiß, dass das Original Blindkopien nennt oder nennen kann, und will es trotzdem ablegen */
  blindkopienBestaetigt: z.boolean().default(false),
});

/** Nichts ging ins Postfach; die Meldung geht an den Inhaber */
export class MailReturnError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 410 | 502 | 503,
    message: string,
    /** blindkopien: geht erst mit blindkopienBestaetigt weiter */
    readonly reason?: "blindkopien",
    /** Bei 503: Der Zugriff ließ sich nicht protokollieren */
    readonly code?: typeof ACCESS_NOT_LOGGED,
  ) {
    super(message);
  }
}

interface MailToReturn extends Omit<MailToPlace, "knownAddresses"> {
  documentId: string;
  /** Nennt Blindkopien, oder ihr Kopf lässt sich nicht sicher lesen */
  mayNameBcc: boolean;
}

/** Die Mail aus dem Archiv, ihr Hash geprüft; aus einem Journalbericht die enthaltene, denn der Bericht nennt BCC */
async function loadMail({ db, speicher }: DocumentEnvironment, documentId: string): Promise<MailToReturn> {
  const document = await loadDocument(db, documentId);
  const [mail] = await db
    .select({ sentAt: emailsTable.gesendetAm })
    .from(emailsTable)
    .where(eq(emailsTable.dokumentId, documentId));
  if (!document || !mail) throw new MailReturnError(404, "Keine Mail");
  if ((await fuerDokument(db, documentId))?.bestaetigtAm)
    throw new MailReturnError(410, "Die Mail ist im Archiv gelöscht");
  const original = await speicher.laden(document.sha256).catch((err: { code?: string }) => {
    throw new MailReturnError(
      409,
      err?.code === "ENOENT"
        ? "Das Original fehlt im Speicher. Im Postfach ist nichts geändert."
        : "Das Original wurde verändert oder lässt sich nicht lesen, sein SHA-256 passt nicht. Im Postfach ist nichts geändert.",
    );
  });
  const isReport = await journalReportOf(db, documentId);
  const raw = isReport ? (await readJournalReport(new Uint8Array(original)))?.contained : new Uint8Array(original);
  if (!raw)
    throw new MailReturnError(
      409,
      "Belegt kann diesen Journalbericht nicht lesen. Ihn selbst legt es nicht zurück, weil er auch Blindkopien nennt.",
    );
  const versions = await db
    .select({ sha256: returnedMails.sha256Postfach })
    .from(returnedMails)
    .where(and(eq(returnedMails.dokumentId, documentId), isNotNull(returnedMails.sha256Postfach)));
  return {
    documentId,
    raw,
    sha256: sha256Of(raw),
    sentAt: mail.sentAt,
    knownVersions: versions.map((v) => v.sha256!),
    mayNameBcc: await hidesBcc(raw, [], true),
  };
}

type MailboxRow = typeof mailboxSourcesTable.$inferSelect;

/**
 * Löscht oder verschiebt diese Quelle Mails aus dem Ordner? Holt sie alle Ordner ab, gilt das für jeden, auch einen, den
 * sie noch nicht kennt; frei sind dann der Zielordner ihrer Aktion und was sie auslässt. „Aus dem Archiv“ ist immer frei:
 * Dort läuft keine Aktion (polling.ts, run-actions.ts)
 */
async function clearsFolder(db: Database, store: MailboxStore, c: MailboxRow, folder: Folder): Promise<boolean> {
  if (store.isReturnFolder(folder)) return false;
  // Über JMAP und IMAP heißt derselbe Ordner gleich, seine ID ist aber eine andere
  if (!c.alleOrdner) return store.isConfigured(folder, c.ordner) || sameFolderName(folder.pfad, c.ordner);
  if ([folder.id, folder.pfad].includes(c.aktionZiel ?? "")) return false;
  const known = (await listFetchedFolders(db, c.id))?.find((o) => o.ordner === folder.pfad);
  return !known || known.stand === "abgerufen";
}

/** Der Zielordner; gesperrt, solange eine Quelle desselben Postfachs dort abholt und danach löscht oder verschiebt */
async function targetFolder(db: Database, store: MailboxStore, q: MailboxRow, wanted: string | null) {
  const folder: Folder | undefined = wanted
    ? (await store.folders()).find((o) => o.id === wanted)
    : await store.ensureFolder(RETURN_FOLDER);
  if (!folder) throw new MailReturnError(400, "Den Ordner gibt es im Postfach nicht");
  if (folder.papierkorb)
    throw new MailReturnError(
      400,
      `„${folder.pfad}“ ist ein Papierkorb und leert sich von selbst. Wähle einen anderen.`,
    );
  // Der eigene Ordner, eben gefunden oder angelegt: Dort läuft keine Aktion
  if (!wanted) return folder;
  const clearing = await db
    .select()
    .from(mailboxSourcesTable)
    .where(and(sameMailbox(mailboxSourcesTable, q), inArray(mailboxSourcesTable.aktion, ["loeschen", "verschieben"])));
  for (const c of clearing)
    if (await clearsFolder(db, store, c, folder))
      throw new MailReturnError(
        409,
        `Aus „${folder.pfad}“ löscht oder verschiebt Belegt abgeholte Mails. Wähle „${RETURN_FOLDER}“ oder schalte unter Quellen die Aktion nach dem Abholen ab.`,
      );
  return folder;
}

/** Hält den Versuch fest, bevor etwas ins Postfach geht; ein offener von früher ist abgebrochen, denn die Sperre ist frei */
function beginReturn(db: Database, actor: string, mail: MailToReturn, q: MailboxRow, folder: Folder) {
  return withActor(db, actor, async (tx) => {
    await tx
      .update(returnedMails)
      .set({ ergebnis: "fehler", meldung: "Unterbrochen, Ergebnis unbekannt", beendetAm: new Date() })
      .where(and(eq(returnedMails.dokumentId, mail.documentId), isNull(returnedMails.beendetAm)));
    const [row] = await tx
      .insert(returnedMails)
      .values({
        dokumentId: mail.documentId,
        host: q.host,
        benutzer: q.benutzer,
        ordner: folder.pfad,
        sha256: mail.sha256,
        blindkopienBestaetigt: mail.mayNameBcc,
      })
      .returning({ id: returnedMails.id });
    return row!.id;
  });
}

const NO_PERMISSION = /permission|not permitted|access denied|not authorized|read-?only/i;

/** Die Meldung zu einem Fehler des Mailservers; bei bekanntem Grund ein fester Satz, nie mit Zugangsdaten */
export function describeStoreError(err: unknown, secrets: string[]): string {
  const e = err as { serverResponseCode?: unknown; responseText?: unknown; typ?: unknown } | null;
  const code = String(e?.typ ?? e?.serverResponseCode ?? "").toUpperCase();
  if (["NOPERM", "FORBIDDEN", "ACCOUNTREADONLY"].includes(code) || NO_PERMISSION.test(String(e?.responseText ?? "")))
    return "Belegt fehlt das Recht, in diesem Postfach oder Ordner Mails abzulegen. Gib dem Zugang beim Anbieter Schreibrechte.";
  if (code === "OVERQUOTA") return "Das Postfach ist voll. Schaffe dort Platz und versuche es noch einmal.";
  if (code === "ALREADYEXISTS")
    return "Der Mailserver hat schon eine andere Mail mit derselben Kennung und nimmt diese deshalb nicht an. Die andere ist unverändert.";
  if (["APPENDLIMIT", "TOOBIG", "TOOLARGE"].includes(code)) return "Die Mail ist für den Mailserver zu groß.";
  const reason = classifyMailboxError(err);
  if (reason !== "unbekannt") return `${REASON_MESSAGES[reason]}.`;
  return `Der Mailserver hat die Mail nicht angenommen: ${sanitizeMailboxError(err, secrets)}.`;
}

/** Frühere Versuche mit demselben Ziel: wo die Mail danach lag, und ob einer ohne Ergebnis endete */
async function earlierAttempts(db: Database, mail: MailToReturn, q: MailboxRow, folder: Folder) {
  const earlier = await db
    .select()
    .from(returnedMails)
    .where(
      and(
        eq(returnedMails.dokumentId, mail.documentId),
        eq(returnedMails.host, q.host),
        eq(returnedMails.benutzer, q.benutzer),
        eq(returnedMails.ordner, folder.pfad),
      ),
    )
    .orderBy(desc(returnedMails.begonnenAm));
  return {
    addresses: earlier.flatMap(({ uid, uidValidity, jmapId }): StoredAddress[] =>
      jmapId ? [{ jmapId }] : uid !== null && uidValidity !== null ? [{ uid, uidValidity }] : [],
    ),
    // Liegt das Original dort, ist es wohl von diesem Versuch
    onlyFailed: earlier.some((e) => e.ergebnis === "fehler") && !earlier.some((e) => e.ergebnis === "abgelegt"),
  };
}

/** Läuft, unmittelbar bevor die Mail das Archiv verlässt; wirft es, geht nichts ins Postfach */
type OnSend = (documentIds: string[]) => Promise<void>;

/** Alles, was die offene Verbindung braucht: Ziel prüfen, Versuch festhalten, ablegen, Ergebnis festhalten */
async function returnTo(
  store: MailboxStore,
  { db }: DocumentEnvironment,
  {
    mail,
    q,
    wanted,
    actor,
    secrets,
    isHeld,
    onSend,
  }: {
    mail: MailToReturn;
    q: MailboxRow;
    wanted: string | null;
    actor: string;
    secrets: string[];
    isHeld: () => Promise<boolean>;
    onSend: OnSend;
  },
): Promise<MailReturn> {
  const folder = await targetFolder(db, store, q, wanted);
  const assertHeld = async () => {
    if (!(await isHeld())) throw new MailReturnError(409, RUNNING);
  };
  await assertHeld();
  const id = await beginReturn(db, actor, mail, q, folder);
  const finish = (values: Partial<typeof returnedMails.$inferInsert>) =>
    withActor(db, actor, (tx) =>
      tx
        .update(returnedMails)
        .set({ ...values, beendetAm: new Date() })
        .where(and(eq(returnedMails.id, id), isNull(returnedMails.beendetAm))),
    );
  const beforeAppend = async () => {
    await onSend([mail.documentId]).catch(async (err: Error) => {
      await finish({ ergebnis: "fehler", meldung: err.message });
      throw new MailReturnError(503, err.message, undefined, ACCESS_NOT_LOGGED);
    });
    await assertHeld();
  };
  const { addresses, onlyFailed } = await earlierAttempts(db, mail, q, folder);
  const placed = await store
    .open(folder)
    .then(() => placeMail(store, { ...mail, knownAddresses: addresses }, beforeAppend))
    .catch(async (err: unknown) => {
      // Schon festgehalten: vor dem Ablegen abgelehnt, oder ein anderer Vorgang hat übernommen
      if (err instanceof MailReturnError) throw err;
      // Bricht die Verbindung ab, kann die Mail schon angekommen sein; der nächste Versuch sieht zuerst nach
      const message = `${describeStoreError(err, secrets)} Ein neuer Versuch legt die Mail nicht doppelt ab.`;
      await finish({ ergebnis: "fehler", meldung: message });
      throw new MailReturnError(502, message);
    });
  const { verified } = placed;
  const earlier = !placed.placed && verified !== null && onlyFailed;
  await finish({
    ergebnis: placed.placed || earlier ? "abgelegt" : "vorhanden",
    // Nur Geprüftes: Was hier steht, nimmt der Abruf nicht noch einmal auf
    ...(verified ? { sha256Postfach: verified.sha256, ...verified.address } : {}),
    meldung: earlier ? "Lag schon im Postfach, vermutlich vom früheren Versuch" : null,
  });
  return {
    ergebnis: placed.placed ? "abgelegt" : "vorhanden",
    postfach: q.benutzer,
    ordner: folder.pfad,
    unveraendert: verified ? verified.sha256 === mail.sha256 : null,
  };
}

const RUNNING =
  "Diese Mail wird gerade zurückgelegt, oder der letzte Versuch wurde unterbrochen. Versuche es in fünf Minuten noch einmal.";

/** Legt die Mail eines Dokuments in ein Postfach zurück; wirft MailReturnError mit dem Grund */
export async function returnMail(
  environment: DocumentEnvironment,
  key: Buffer,
  documentId: string,
  input: z.infer<typeof MailReturnInput>,
  actor: string,
  openMailbox: OpenImapMailbox,
  { onSend = async () => {}, ...options }: MailboxPollingOptions & { onSend?: OnSend } = {},
): Promise<MailReturn> {
  const { db } = environment;
  const mail = await loadMail(environment, documentId);
  const [q] = await db.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, input.quelleId));
  if (!q) throw new MailReturnError(404, "Das Postfach gibt es nicht");
  if (!canWriteToMailbox(q))
    throw new MailReturnError(409, "Dieses Postfach darf Belegt nur lesen. Wähle ein anderes.");
  await assertActive(db, q.id).catch((err: unknown) => {
    throw err instanceof MailboxInactiveError ? new MailReturnError(409, err.message) : err;
  });
  if (mail.mayNameBcc && !input.blindkopienBestaetigt)
    throw new MailReturnError(
      409,
      "Im Original stehen Blindkopien (BCC), oder es lässt sich nicht sicher lesen. Wer das Postfach liest, könnte sie sehen. Bestätige das, um es trotzdem zurückzulegen.",
      "blindkopien",
    );
  const secrets: string[] = [];
  // Ein Fehler der Datenbank trägt Anweisung und Parameter: Der geht nie als Meldung hinaus
  const explain = (err: unknown): never => {
    if (err instanceof MailReturnError || String((err as Error)?.message).startsWith("Failed query")) throw err;
    throw new MailReturnError(502, describeStoreError(err, secrets));
  };
  const locked = await withReturnLock(db, documentId, async (isHeld) => {
    const access: MailboxConnection = await loadMailboxConnection(db, key, q, actor, options).catch((err: unknown) => {
      if (err instanceof CompanyAccessError) throw new MailReturnError(409, err.message);
      // Ohne Rohtext: Das gespeicherte Geheimnis, das darin stehen könnte, ist hier nicht bekannt
      throw new MailReturnError(502, `${REASON_MESSAGES.anmeldung}. Rufe es unter Quellen ab, dort steht der Grund.`);
    });
    secrets.push(access.password, access.accessToken ?? "", access.refreshToken ?? "");
    const store = await (q.art === "jmap"
      ? openJmapStore(access, options.fetchRequest)
      : openImapStore(access, openMailbox)
    ).catch(explain);
    try {
      return await returnTo(store, environment, {
        mail,
        q,
        wanted: input.ordner ?? null,
        actor,
        secrets,
        isHeld,
        onSend,
      }).catch(explain);
    } finally {
      await store.close().catch(() => {});
    }
  });
  if (!locked) throw new MailReturnError(409, RUNNING);
  return locked.result;
}
