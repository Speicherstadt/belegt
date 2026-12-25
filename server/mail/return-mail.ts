import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { isReturnFolder, type MailReturn, RETURN_FOLDER } from "../../shared/api/documents.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { mails, quellen } from "../db/schema.ts";
import { returnedMails } from "../db/schema-mail.ts";
import { laden, type Umgebung } from "../dokumente/dokumente.ts";
import { fuerDokument } from "../loeschung/loeschung.ts";
import { type AbrufOptionen, type Oeffnen, type Ordner, type Zugang, zugangZu } from "./abruf.ts";
import { listFetchedFolders } from "./all-folders.ts";
import { CompanyAccessError } from "./company-access.ts";
import { journalReportOf } from "./deliveries.ts";
import { emlLesen } from "./eml.ts";
import { openJmapStore } from "./jmap-store.ts";
import { readJournalReport } from "./journal-report.ts";
import { assertActive, MailboxInactiveError } from "./mailbox-active.ts";
import { canStoreMail, type MailboxStore, openImapStore, type StoredAddress } from "./mailbox-store.ts";
import { bereinigen, fehlerGrund, GRUND_MELDUNG } from "./pruefen.ts";

/*
 * Legt eine archivierte Mail in ein eingerichtetes Postfach zurück (docs/eingang.md). Der Versuch steht im Protokoll
 * (zurueckgelegte_mails), bevor etwas ins Postfach geht: Bricht er ab, wissen Abruf und Aktionen trotzdem von der Mail
 * (returned-mails.ts), und der nächste Versuch findet sie im Ordner, statt sie noch einmal abzulegen.
 */

export const MailReturnInput = z.object({
  quelleId: z.uuid(),
  /** IMAP: voller Pfad, JMAP: Mailbox-ID (GET /api/quellen/:id/ordner); fehlt er, „Aus dem Archiv“ */
  ordner: z.string().min(1).max(1000).nullish(),
});

/** Nichts ging ins Postfach; die Meldung geht an den Inhaber */
export class MailReturnError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 410 | 502,
    message: string,
  ) {
    super(message);
  }
}

/** So lange gilt ein Vorgang ohne Ergebnis als laufend; danach ist er abgebrochen, etwa durch einen Neustart */
const RUNNING = sql`interval '10 minutes'`;
/** So viele gleich aussehende Mails liest Belegt im Zielordner höchstens */
const MAX_CANDIDATES = 10;

interface MailToReturn {
  documentId: string;
  raw: Uint8Array;
  sha256: string;
  sentAt: Date | null;
}

/** Die Mail aus dem Archiv, ihr Hash geprüft; aus einem Journalbericht die enthaltene, denn der Bericht nennt BCC */
async function loadMail({ db, speicher }: Umgebung, documentId: string): Promise<MailToReturn> {
  const document = await laden(db, documentId);
  const [mail] = await db.select({ sentAt: mails.gesendetAm }).from(mails).where(eq(mails.dokumentId, documentId));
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
  return { documentId, raw, sha256: sha256Of(raw), sentAt: mail.sentAt };
}

type MailboxRow = typeof quellen.$inferSelect;

/**
 * Löscht oder verschiebt diese Quelle Mails aus dem Ordner? Holt sie alle Ordner ab, gilt das für jeden, auch einen, den
 * sie noch nicht kennt. Frei sind dann der Zielordner ihrer Aktion, was sie auslässt und „Aus dem Archiv“, sonst gäbe es
 * kein Ziel; dort schützt das Wiedererkennen (returned-mails.ts)
 */
async function clearsFolder(db: Datenbank, store: MailboxStore, c: MailboxRow, folder: Ordner): Promise<boolean> {
  if (!c.alleOrdner) return store.isConfigured(folder, c.ordner);
  if (isReturnFolder(folder.pfad) || folder.id === c.aktionZiel) return false;
  const known = (await listFetchedFolders(db, c.id))?.find((o) => o.ordner === folder.id);
  return !known || known.stand === "abgerufen";
}

/** Der Zielordner; gesperrt, solange eine Quelle desselben Postfachs dort abholt und danach löscht oder verschiebt */
async function targetFolder(db: Datenbank, store: MailboxStore, q: MailboxRow, wanted: string | null) {
  const folder: Ordner | undefined = wanted
    ? (await store.folders()).find((o) => o.id === wanted)
    : await store.ensureFolder(RETURN_FOLDER);
  if (!folder) throw new MailReturnError(400, "Den Ordner gibt es im Postfach nicht");
  if (folder.papierkorb)
    throw new MailReturnError(
      400,
      `„${folder.pfad}“ ist ein Papierkorb und leert sich von selbst. Wähle einen anderen.`,
    );
  const clearing = await db
    .select()
    .from(quellen)
    .where(
      and(
        eq(quellen.host, q.host),
        eq(quellen.benutzer, q.benutzer),
        eq(quellen.art, q.art),
        inArray(quellen.aktion, ["loeschen", "verschieben"]),
      ),
    );
  for (const c of clearing)
    if (await clearsFolder(db, store, c, folder))
      throw new MailReturnError(
        409,
        `Aus „${folder.pfad}“ löscht oder verschiebt Belegt abgeholte Mails. Wähle ${isReturnFolder(folder.pfad) ? "einen anderen Ordner" : `„${RETURN_FOLDER}“`} oder schalte unter Quellen die Aktion nach dem Abholen ab.`,
      );
  return folder;
}

const isUniqueViolation = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return (e?.code ?? e?.cause?.code) === "23505";
};

/** Hält den Versuch fest, bevor etwas ins Postfach geht; je Mail läuft höchstens einer */
async function beginReturn(db: Datenbank, actor: string, mail: MailToReturn, q: MailboxRow, folder: Ordner) {
  try {
    return await mitAkteur(db, actor, async (tx) => {
      await tx
        .update(returnedMails)
        .set({ ergebnis: "fehler", meldung: "Unterbrochen, Ergebnis unbekannt", beendetAm: new Date() })
        .where(
          and(
            eq(returnedMails.dokumentId, mail.documentId),
            isNull(returnedMails.beendetAm),
            lt(returnedMails.begonnenAm, sql`now() - ${RUNNING}`),
          ),
        );
      const [row] = await tx
        .insert(returnedMails)
        .values({
          dokumentId: mail.documentId,
          host: q.host,
          benutzer: q.benutzer,
          ordner: folder.pfad,
          sha256: mail.sha256,
        })
        .returning({ id: returnedMails.id });
      return row!.id;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    throw new MailReturnError(
      409,
      "Diese Mail wird gerade zurückgelegt, oder der letzte Versuch wurde unterbrochen. Versuche es in zehn Minuten noch einmal.",
    );
  }
}

/**
 * Sucht die Mail im geöffneten Ordner: gleiche Rohdaten, oder, weil Exchange Mails umschreibt, dieselbe Message-ID mit
 * gleichem Betreff und Datum. Die Message-ID allein reicht nicht: Eine Mailingliste behält sie und ändert den Betreff
 */
async function findStored(store: MailboxStore, mail: MailToReturn) {
  const wanted = await emlLesen(mail.raw);
  const addresses = await store.find({ messageId: wanted.messageId, size: mail.raw.byteLength });
  for (const address of addresses.slice(-MAX_CANDIDATES)) {
    const raw = await store.load(address);
    if (!raw) continue;
    const sha256 = sha256Of(raw);
    if (sha256 === mail.sha256) return { address, sha256 };
    const found = await emlLesen(raw);
    if (wanted.messageId && (["messageId", "betreff", "datum"] as const).every((k) => found[k] === wanted[k]))
      return { address, sha256 };
  }
  return null;
}

/** Legt die Mail ab, wenn sie nicht schon da ist, und liest sie zurück */
async function placeMail(store: MailboxStore, mail: MailToReturn) {
  const existing = await findStored(store, mail);
  if (existing) return { ...existing, placed: false };
  const address = await store.append(mail.raw, mail.sentAt);
  // Ab hier liegt sie im Postfach: Scheitert das Zurücklesen, ist das kein Fehler mehr
  const stored = address
    ? await store.load(address).then(
        (raw) => (raw ? sha256Of(raw) : null),
        () => null,
      )
    : null;
  if (stored) return { address, sha256: stored, placed: true };
  const found = await findStored(store, mail).catch(() => null);
  return { address: found?.address ?? address, sha256: found?.sha256 ?? null, placed: true };
}

const NO_PERMISSION = /permission|not permitted|access denied|not authorized|read-?only/i;

/** Die Meldung zu einem Fehler des Mailservers; bei bekanntem Grund ein fester Satz, nie mit Zugangsdaten */
export function describeStoreError(err: unknown, secrets: string[]): string {
  const e = err as { serverResponseCode?: unknown; responseText?: unknown; typ?: unknown } | null;
  const code = String(e?.typ ?? e?.serverResponseCode ?? "").toUpperCase();
  if (["NOPERM", "FORBIDDEN", "ACCOUNTREADONLY"].includes(code) || NO_PERMISSION.test(String(e?.responseText ?? "")))
    return "Belegt fehlt das Recht, in diesem Postfach oder Ordner Mails abzulegen. Gib dem Zugang beim Anbieter Schreibrechte.";
  if (code === "OVERQUOTA") return "Das Postfach ist voll. Schaffe dort Platz und versuche es noch einmal.";
  if (["APPENDLIMIT", "TOOBIG", "TOOLARGE"].includes(code)) return "Die Mail ist für den Mailserver zu groß.";
  const reason = fehlerGrund(err);
  if (reason !== "unbekannt") return `${GRUND_MELDUNG[reason]}.`;
  return `Der Mailserver hat die Mail nicht angenommen: ${bereinigen(err, secrets)}.`;
}

const addressColumns = (a: StoredAddress | null) => a ?? {};

/** Ob ein früherer Versuch mit demselben Ziel ohne Ergebnis endete: Liegt die Mail dort, hat Belegt sie da abgelegt */
async function failedBefore(db: Datenbank, mail: MailToReturn, q: MailboxRow, folder: Ordner): Promise<boolean> {
  const earlier = await db
    .select({ ergebnis: returnedMails.ergebnis })
    .from(returnedMails)
    .where(
      and(
        eq(returnedMails.dokumentId, mail.documentId),
        eq(returnedMails.host, q.host),
        eq(returnedMails.benutzer, q.benutzer),
        eq(returnedMails.ordner, folder.pfad),
      ),
    );
  return earlier.some((e) => e.ergebnis === "fehler") && !earlier.some((e) => e.ergebnis === "abgelegt");
}

/** Alles, was die offene Verbindung braucht: Ziel prüfen, Versuch festhalten, ablegen, Ergebnis festhalten */
async function returnTo(
  store: MailboxStore,
  { db }: Umgebung,
  {
    mail,
    q,
    wanted,
    actor,
    secrets,
  }: { mail: MailToReturn; q: MailboxRow; wanted: string | null; actor: string; secrets: string[] },
): Promise<MailReturn> {
  const folder = await targetFolder(db, store, q, wanted);
  const id = await beginReturn(db, actor, mail, q, folder);
  const finish = (values: Partial<typeof returnedMails.$inferInsert>) =>
    mitAkteur(db, actor, (tx) =>
      tx
        .update(returnedMails)
        .set({ ...values, beendetAm: new Date() })
        .where(and(eq(returnedMails.id, id), isNull(returnedMails.beendetAm))),
    );
  const placed = await store
    .open(folder)
    .then(() => placeMail(store, mail))
    .catch(async (err: unknown) => {
      // Bricht die Verbindung ab, kann die Mail schon angekommen sein; der nächste Versuch sieht zuerst nach
      const message = `${describeStoreError(err, secrets)} Ein neuer Versuch legt die Mail nicht doppelt ab.`;
      await finish({ ergebnis: "fehler", meldung: message });
      throw new MailReturnError(502, message);
    });
  const ours = placed.placed || (await failedBefore(db, mail, q, folder));
  await finish({
    ergebnis: ours ? "abgelegt" : "vorhanden",
    // Eine fremde Kopie, die vom Original abweicht, soll der Abruf weiter archivieren
    ...(ours ? { sha256Postfach: placed.sha256, ...addressColumns(placed.address) } : {}),
    meldung: ours && !placed.placed ? "Beim früheren Versuch abgelegt" : null,
  });
  return {
    ergebnis: placed.placed ? "abgelegt" : "vorhanden",
    postfach: q.benutzer,
    ordner: folder.pfad,
    unveraendert: placed.sha256 === null ? null : placed.sha256 === mail.sha256,
  };
}

/** Legt die Mail eines Dokuments in ein Postfach zurück; wirft MailReturnError mit dem Grund */
export async function returnMail(
  environment: Umgebung,
  key: Buffer,
  documentId: string,
  input: z.infer<typeof MailReturnInput>,
  actor: string,
  openMailbox: Oeffnen,
  options: AbrufOptionen = {},
): Promise<MailReturn> {
  const { db } = environment;
  const mail = await loadMail(environment, documentId);
  const [q] = await db.select().from(quellen).where(eq(quellen.id, input.quelleId));
  if (!q) throw new MailReturnError(404, "Das Postfach gibt es nicht");
  if (!canStoreMail(q)) throw new MailReturnError(409, "Dieses Postfach darf Belegt nur lesen. Wähle ein anderes.");
  await assertActive(db, q.id).catch((err: unknown) => {
    throw err instanceof MailboxInactiveError ? new MailReturnError(409, err.message) : err;
  });
  const secrets: string[] = [];
  // Ein Fehler der Datenbank trägt Anweisung und Parameter: Der geht nie als Meldung hinaus
  const explain = (err: unknown): never => {
    if (err instanceof MailReturnError || String((err as Error)?.message).startsWith("Failed query")) throw err;
    throw new MailReturnError(502, describeStoreError(err, secrets));
  };
  const access: Zugang = await zugangZu(db, key, q, actor, options).catch((err: unknown) => {
    if (err instanceof CompanyAccessError) throw new MailReturnError(409, err.message);
    // Ohne Rohtext: Das gespeicherte Geheimnis, das darin stehen könnte, ist hier nicht bekannt
    throw new MailReturnError(502, `${GRUND_MELDUNG.anmeldung}. Rufe es unter Quellen ab, dort steht der Grund.`);
  });
  secrets.push(access.passwort, access.accessToken ?? "", access.refreshToken ?? "");
  const store = await (q.art === "jmap"
    ? openJmapStore(access, options.abfragen)
    : openImapStore(access, openMailbox)
  ).catch(explain);
  try {
    return await returnTo(store, environment, { mail, q, wanted: input.ordner ?? null, actor, secrets }).catch(explain);
  } finally {
    await store.close().catch(() => {});
  }
}
