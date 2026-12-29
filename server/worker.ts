import { deleteExpiredAccesses } from "./access-log/access-log.ts";
import { createAiSuggestions } from "./ai/suggestions.ts";
import { createPendingArchiveCopies } from "./archive-copies/archive-copies.ts";
import { checkChain } from "./audit/chain.ts";
import { extractPendingContent, removeBccFromTexts } from "./content/content.ts";
import { isOcrAvailable } from "./content/ocr.ts";
import { parseEncryptionKey } from "./crypto.ts";
import { connectDatabase } from "./db/client.ts";
import { assertNotNewer } from "./db/migrations.ts";
import { databaseAccessWarning, readDatabaseAccess } from "./db/permissions.ts";
import { entfernenNachholen } from "./deletion/deletion.ts";
import { validateInvoices } from "./e-invoice/validation.ts";
import { readEnv } from "./env.ts";
import { sendPendingForwardings } from "./forwarding/forwarding.ts";
import { type FolderState, readInboxFolder } from "./inbox-folder/inbox-folder.ts";
import { trainClassifier } from "./learning/learning.ts";
import { mailboxLoops } from "./mail/mailbox-loops.ts";
import { oauthConfigFromEnv } from "./mail/oauth.ts";
import { releaseHeldLocks } from "./mail/poll-lease.ts";
import { createMatchingSuggestions } from "./matching/suggestions.ts";
import { sendNotifications } from "./notifications/notify.ts";
import { type MailSender, notificationMailFromEnv } from "./notifications/smtp.ts";
import { runNextImport } from "./paperless/run-import.ts";
import { generatePreviews } from "./preview/preview.ts";
import { protectProcessMemory } from "./process-memory.ts";
import { splitScanFile } from "./scan-splitting/split.ts";
import { onShutdown } from "./shutdown.ts";
import { storageFromEnv } from "./storage/configuration.ts";
import { syncObjectLocks } from "./storage/object-locks.ts";
import type { LockableStorage } from "./storage/s3.ts";
import { storageRetryLoop } from "./storage/storage-retry-loop.ts";
import { generateThumbnails } from "./thumbnails/thumbnails.ts";
import { recordTimestamp } from "./timestamps/timestamps.ts";
import { checkForUpdate } from "./version-check/version-check.ts";
import { zustellen } from "./webhooks/webhooks.ts";
import { runWorkflows } from "./workflows/execute.ts";

/*
 * Worker als eigener Prozess: ruft die Postfächer alle ABRUF_MINUTEN ab und führt danach fällige Aktionen dort aus, gleicht die Firmenpostfächer ab, stellt alle 15 Sekunden Webhooks zu, liest
 * Text und E-Rechnungen neuer Dokumente, führt Workflows aus, wertet Zuordnungsregeln aus, lernt aus den Einordnungen, importiert aus Paperless-ngx und, wenn eingerichtet, liest den Eingangsordner
 * und erzeugt Vorschaubilder und durchsuchbare PDFs von Scans; mit MAIL_SMTP_URL verschickt er Benachrichtigungen. Getrennt vom Server, damit ein hängender Abruf oder eine schwere Datei keine Anfrage
 * aufhält. Migrationen wendet der Server an, nicht der Worker.
 */
protectProcessMemory();
const env = readEnv();
if (!env.DATABASE_URL) throw new Error("DATABASE_URL fehlt");
if (!env.BELEGT_SCHLUESSEL) throw new Error("BELEGT_SCHLUESSEL fehlt");
const encryptionKey = parseEncryptionKey(env.BELEGT_SCHLUESSEL);
const { db, sql } = connectDatabase(env.DATABASE_URL);
await assertNotNewer(sql);
// Mehr Rechte als nötig: Warnung im Log, Betrieb wie bisher (docs/absicherung.md, „Getrennte Datenbankrollen“)
const warning = databaseAccessWarning(await readDatabaseAccess(sql));
if (warning) console.warn(`Worker: ${warning}`);
const { storage, lockableStorage } = storageFromEnv(env);

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function webhookDeliveryLoop() {
  for (;;) {
    const results = await zustellen(db, encryptionKey).catch((err) => {
      console.error(`Webhooks fehlgeschlagen: ${errorMessage(err)}`);
      return {};
    });
    for (const [name, e] of Object.entries(results)) {
      if (e.zugestellt || e.fehler)
        console.log(`Webhook ${name}: ${e.zugestellt} zugestellt${e.fehler ? `, Fehler: ${e.fehler}` : ""}`);
    }
    await Bun.sleep(15_000);
  }
}

/** Originale an Adressen senden (Workflow-Aktion), alle 15 Sekunden; bei vollem Stapel gleich weiter */
async function forwardingLoop() {
  for (;;) {
    const r = await sendPendingForwardings(
      { db, speicher: storage },
      { schluessel: encryptionKey, basisUrl: env.BETTER_AUTH_URL },
    ).catch((err) => {
      console.error(`Weitergaben fehlgeschlagen: ${errorMessage(err)}`);
      return { gesendet: 0, fehler: 0 };
    });
    // Nur Zahlen: Adressen und Kopfzeilen gehören nicht ins Log
    if (r.gesendet || r.fehler) console.log(`Weitergaben: ${r.gesendet} gesendet, ${r.fehler} fehlgeschlagen`);
    if (r.gesendet + r.fehler < 10) await Bun.sleep(15_000);
  }
}

/** Liest Text und E-Rechnungen neuer Dokumente; bei vollem Stapel gleich weiter */
async function contentProcessingLoop() {
  await removeBccFromTexts(db).then(
    (count) => count && console.log(`Inhalte: Blindkopien aus dem Suchtext von ${count} Mails entfernt`),
    (err) => console.error(`Blindkopien im Suchtext nicht entfernt: ${errorMessage(err)}`),
  );
  for (;;) {
    const r = await extractPendingContent({ db, speicher: storage }).catch((err) => ({
      processed: 0,
      failed: 0,
      meldung: errorMessage(err),
    }));
    if (r.processed || r.failed) console.log(`Inhalte: ${r.processed} gelesen, ${r.failed} nicht lesbar`);
    if ("meldung" in r) console.error(`Inhalte: ${r.meldung}`);
    if (r.processed + r.failed < 20) await Bun.sleep(15_000);
  }
}

/** Workflows für neue und eingeordnete Dokumente, alle 5 Sekunden; bei vollem Stapel gleich weiter */
async function workflowLoop() {
  for (;;) {
    const r = await runWorkflows(db).catch((err) => {
      console.error(`Workflows fehlgeschlagen: ${errorMessage(err)}`);
      return { executed: 0, failed: 0, waiting: 0 };
    });
    if (r.executed || r.failed) console.log(`Workflows: ${r.executed} ausgeführt, ${r.failed} fehlgeschlagen`);
    if (r.executed + r.failed < 50) await Bun.sleep(5_000);
  }
}

/** Zuordnungsregeln für Dokumente im Eingang, sobald ihr Text gelesen ist, alle 10 Sekunden */
async function matchingLoop() {
  for (;;) {
    const r = await createMatchingSuggestions(db).catch((err) => {
      console.error(`Zuordnungsregeln fehlgeschlagen: ${errorMessage(err)}`);
      return { ausgewertet: 0, treffer: 0 };
    });
    if (r.ausgewertet) console.log(`Zuordnungsregeln: ${r.ausgewertet} ausgewertet, ${r.treffer} mit Vorschlag`);
    if (r.ausgewertet < 20) await Bun.sleep(10_000);
  }
}

/** Lernt aus den Einordnungen neu, wenn sich etwas getan hat (oder eine Löschung das Modell entfernt hat), alle 10 Minuten */
async function learningLoop() {
  for (;;) {
    await trainClassifier(db).then(
      (r) => r.trained && console.log(`Gelernte Vorschläge: aus ${r.examples} Dokumenten gelernt`),
      (err) => console.error(`Lernen fehlgeschlagen: ${errorMessage(err)}`),
    );
    await Bun.sleep(600_000);
  }
}

/** Mit S3: Sperren im Bucket bis zum Fristende verlängern, jede Minute */
async function objectLockLoop(storage: LockableStorage) {
  const position = { ab: "" };
  for (;;) {
    const r = await syncObjectLocks(db, storage, position).catch((err) => ({
      gesetzt: 0,
      fehler: errorMessage(err),
      weiter: "",
    }));
    position.ab = r.weiter;
    if (r.gesetzt || r.fehler)
      console.log(`Sperren im Bucket: ${r.gesetzt} verlängert${r.fehler ? `, Fehler: ${r.fehler}` : ""}`);
    await Bun.sleep(60_000);
  }
}

/** Dateien gelöschter Dokumente, die der Speicher noch nicht entfernen durfte (S3: gesperrt), stündlich wieder */
async function fileRemovalLoop() {
  for (;;) {
    const r = await entfernenNachholen(db, storage).catch((err) => ({ entfernt: 0, fehler: errorMessage(err) }));
    if (r.entfernt || r.fehler)
      console.log(`Gelöschte Dateien: ${r.entfernt} entfernt${r.fehler ? `, noch nicht: ${r.fehler}` : ""}`);
    await Bun.sleep(3_600_000);
  }
}

/** Mit TSA_URL: einmal am Tag ein Zeitstempel über den Kopf der Kette, wenn etwas dazukam */
async function timestampLoop(serviceUrl: string) {
  for (;;) {
    await recordTimestamp(db, serviceUrl, { intervalHours: 24 }).then(
      (z) => z && console.log(`Zeitstempel über Eintrag ${z.seq}: ${z.zeit.toISOString()}`),
      (err) => console.error(`Zeitstempel fehlgeschlagen: ${errorMessage(err)}`),
    );
    await Bun.sleep(3_600_000);
  }
}

/**
 * Mit KI_URL und KI_MODELL: Vorschläge zur Einordnung für den Eingang, alle 30 Sekunden; mit VORSCHAU_URL warten alte
 * Office-Formate auf ihren Text aus der Ansicht
 */
async function aiSuggestionLoop(config: { url: string; modell: string }) {
  for (;;) {
    const r = await createAiSuggestions(db, config, { vorschau: Boolean(env.VORSCHAU_URL) }).catch((err) => ({
      erzeugt: 0,
      fehler: 1,
      meldung: errorMessage(err),
    }));
    if (r.erzeugt || r.fehler) console.log(`KI-Vorschläge: ${r.erzeugt} erzeugt, ${r.fehler} fehlgeschlagen`);
    if (r.erzeugt + r.fehler < 5) await Bun.sleep(30_000);
  }
}

/** Mit VORSCHAU_URL: Ansichten als PDF für Office-Dateien, alle 30 Sekunden */
async function previewLoop(url: string) {
  for (;;) {
    const r = await generatePreviews({ db, speicher: storage }, url).catch((err) => ({
      erzeugt: 0,
      fehler: 0,
      meldung: errorMessage(err),
    }));
    if (r.erzeugt || r.fehler) console.log(`Ansichten: ${r.erzeugt} erzeugt, ${r.fehler} nicht umwandelbar`);
    if ("meldung" in r) console.error(`Ansichten: ${r.meldung}`);
    if (r.erzeugt + r.fehler < 5) await Bun.sleep(30_000);
  }
}

/** Mit VALIDATOR_URL: E-Rechnungen mit dem Validator der KoSIT prüfen, alle 30 Sekunden; bei vollem Stapel gleich weiter */
async function invoiceValidationLoop(url: string) {
  for (;;) {
    const r = await validateInvoices({ db, speicher: storage }, url).catch((err) => ({
      geprueft: 0,
      ungueltig: 0,
      meldung: errorMessage(err),
    }));
    if (r.geprueft) console.log(`E-Rechnungen: ${r.geprueft} geprüft, davon ${r.ungueltig} ungültig`);
    if (r.meldung) console.error(`E-Rechnungen: ${r.meldung}, später noch einmal`);
    if (r.geprueft < 10) await Bun.sleep(30_000);
  }
}

/** Vorschaubilder der ersten Seite, alle 15 Sekunden; bei vollem Stapel gleich weiter */
async function thumbnailLoop() {
  for (;;) {
    const r = await generateThumbnails({ db, speicher: storage }).catch((err) => ({
      erzeugt: 0,
      fehler: 0,
      meldung: errorMessage(err),
    }));
    if (r.erzeugt || r.fehler) console.log(`Vorschaubilder: ${r.erzeugt} erzeugt, ${r.fehler} nicht möglich`);
    if ("meldung" in r) console.error(`Vorschaubilder: ${r.meldung}`);
    if (r.erzeugt + r.fehler < 10) await Bun.sleep(15_000);
  }
}

/** Mit Tesseract und ARCHIVFASSUNG: durchsuchbare PDFs von Scans, alle 30 Sekunden; bei vollem Stapel gleich weiter */
async function archiveCopyLoop() {
  for (;;) {
    const r = await createPendingArchiveCopies({ db, speicher: storage }).catch((err) => ({
      created: 0,
      failed: 0,
      message: errorMessage(err),
    }));
    if (r.created || r.failed) console.log(`Archivfassungen: ${r.created} erzeugt, ${r.failed} nicht möglich`);
    if ("message" in r) console.error(`Archivfassungen: ${r.message}`);
    if (r.created + r.failed < 3) await Bun.sleep(30_000);
  }
}

/**
 * Mit EINGANG_ORDNER: alle 5 Sekunden ein Blick in den Ordner; aufgenommen wird, was zwei Blicke lang gleich bleibt.
 * PDFs mit Trennblättern werden vorher geteilt; scheitert das, kommt der Stapel unverändert ins Archiv.
 */
async function inboxFolderLoop(folder: string) {
  let state: FolderState = new Map();
  let lastError = "";
  // Was sich nicht lesen lässt, steht einmal im Log, nicht alle 5 Sekunden
  let lastSkipped = "";
  const splitScan = (bytes: Uint8Array, name: string) =>
    splitScanFile(bytes, name, { code: env.TRENNBLATT_CODE }).catch((err) => {
      console.error(`Eingangsordner: ${name} nicht geteilt, unverändert aufgenommen: ${errorMessage(err)}`);
      return null;
    });
  for (;;) {
    try {
      const r = await readInboxFolder(
        { db, speicher: storage },
        { directory: folder, state, split: splitScan, tagSubfolders: env.EINGANG_ORDNER_TAGS },
      );
      state = r.state;
      lastError = "";
      const { imported, duplicates, failed, retry } = r.result;
      if (imported || duplicates) console.log(`Eingangsordner: ${imported} aufgenommen, ${duplicates} schon im Archiv`);
      for (const t of r.result.duplicateFiles)
        console.log(`Eingangsordner: ${t.path} liegt schon als ASN ${t.asn} im Archiv, nicht neu aufgenommen`);
      for (const f of failed) console.error(`Eingangsordner: ${f.path} nach fehler/ verschoben: ${f.message}`);
      for (const f of retry) console.error(`Eingangsordner: ${f.path} später noch einmal: ${f.message}`);
      const skipped = r.result.skippedFolders.map((u) => `${u.path} (${u.message})`).join(", ");
      if (skipped && skipped !== lastSkipped) console.error(`Eingangsordner: übersprungen, nicht lesbar: ${skipped}`);
      lastSkipped = skipped;
    } catch (err) {
      // Fehlt der Ordner etwa, steht das einmal im Log, nicht alle 5 Sekunden
      if (errorMessage(err) !== lastError) console.error(`Eingangsordner: ${errorMessage(err)}`);
      lastError = errorMessage(err);
    }
    await Bun.sleep(5_000);
  }
}

/** Importe aus Paperless-ngx (API und Export), einer nach dem anderen; alle 10 Sekunden ein Blick, ob einer wartet */
async function paperlessImportLoop() {
  for (;;) {
    const r = await runNextImport(
      { db, speicher: storage },
      { key: encryptionKey, importDirectory: env.IMPORT_ORDNER },
    ).catch((err) => {
      console.error(`Import aus Paperless-ngx fehlgeschlagen: ${errorMessage(err)}`);
      return null;
    });
    if (r) console.log(`Import aus Paperless-ngx ${r.id}: ${r.status}${r.meldung ? `, ${r.meldung}` : ""}`);
    else await Bun.sleep(10_000);
  }
}

/**
 * Prüfung von Kette, Kopf und Siegeln einmal am Tag, gespeichert für Startseite und Benachrichtigungen
 * (server/audit/chain.ts); ob sie fällig ist, steht in der Datenbank und übersteht einen Neustart
 */
async function chainCheckLoop() {
  for (;;) {
    await checkChain(db, "system:worker", { dueAt: new Date() })
      .then((run) => {
        if (run)
          console.log(
            `Prüfung der Kette: ${run.ok ? "keine Befunde" : `${run.befunde} Befunde`}, ${run.eintraege} Einträge`,
          );
      })
      .catch((err) => console.error(`Prüfung der Kette fehlgeschlagen: ${errorMessage(err)}`));
    await Bun.sleep(3_600_000);
  }
}

/** Einträge im Zugriffsprotokoll nach ihrer Frist löschen, stündlich, auch wenn es inzwischen aus ist */
async function accessLogCleanupLoop() {
  for (;;) {
    await deleteExpiredAccesses(db)
      .then((count) => count && console.log(`Zugriffsprotokoll: ${count} abgelaufene Einträge gelöscht`))
      .catch((err) => console.error(`Zugriffsprotokoll: Löschen fehlgeschlagen: ${errorMessage(err)}`));
    await Bun.sleep(3_600_000);
  }
}

/**
 * Wenn der Inhaber es einschaltet: einmal am Tag nach einer neuen Version fragen. Der Blick in die Datenbank jede Minute
 * sorgt nur dafür, dass die erste Antwort bald nach dem Einschalten da ist.
 */
async function versionCheckLoop() {
  for (;;) {
    await checkForUpdate(db).catch((err) =>
      console.log(`Neue Version: Nachsehen fehlgeschlagen (${errorMessage(err)})`),
    );
    await Bun.sleep(60_000);
  }
}

/**
 * Mit MAIL_SMTP_URL: Benachrichtigungen alle 15 Minuten; die Kette aus ihrem letzten Lauf. Ins Log kommen nur Zahlen,
 * nie Adresse oder Passwort des SMTP-Servers.
 */
async function notificationLoop(sendMail: MailSender) {
  for (;;) {
    const now = new Date();
    const r = await sendNotifications(
      { db, sendMail, baseUrl: env.BETTER_AUTH_URL },
      { now, today: new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(now) },
    ).catch((err) => {
      console.error(`Benachrichtigungen fehlgeschlagen: ${errorMessage(err)}`);
      return null;
    });
    if (r && (r.sent || r.failed))
      console.log(`Benachrichtigungen: ${r.sent} gesendet${r.failed ? `, ${r.failed} nicht zugestellt` : ""}`);
    await Bun.sleep(900_000);
  }
}

// Ein laufender Abruf gibt sein Postfach frei, sonst wartet der nächste Prozess auf die Frist der Sperre
onShutdown(() => releaseHeldLocks(db));

const mail = notificationMailFromEnv(env);
if (!mail) console.log("Benachrichtigungen per Mail aus: MAIL_SMTP_URL fehlt");

await Promise.all([
  ...mailboxLoops({ db, speicher: storage }, encryptionKey, {
    minuten: env.ABRUF_MINUTEN,
    oauth: oauthConfigFromEnv(env),
  }),
  paperlessImportLoop(),
  webhookDeliveryLoop(),
  forwardingLoop(),
  storageRetryLoop(db),
  contentProcessingLoop(),
  workflowLoop(),
  matchingLoop(),
  learningLoop(),
  fileRemovalLoop(),
  chainCheckLoop(),
  accessLogCleanupLoop(),
  versionCheckLoop(),
  thumbnailLoop(),
  ...(env.ARCHIVFASSUNG && isOcrAvailable() ? [archiveCopyLoop()] : []),
  ...(lockableStorage ? [objectLockLoop(lockableStorage)] : []),
  ...(env.EINGANG_ORDNER ? [inboxFolderLoop(env.EINGANG_ORDNER)] : []),
  ...(env.TSA_URL ? [timestampLoop(env.TSA_URL)] : []),
  ...(mail ? [notificationLoop(mail.sendMail)] : []),
  ...(env.VORSCHAU_URL ? [previewLoop(env.VORSCHAU_URL)] : []),
  ...(env.VALIDATOR_URL ? [invoiceValidationLoop(env.VALIDATOR_URL)] : []),
  ...(env.KI_URL && env.KI_MODELL ? [aiSuggestionLoop({ url: env.KI_URL, modell: env.KI_MODELL })] : []),
]);
