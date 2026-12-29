import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { PDFDocument, StandardFonts } from "pdf-lib";
import postgres from "postgres";
import { SMTPServer } from "smtp-server";
import { createAiSuggestions } from "../server/ai/suggestions.ts";
import { createApp } from "../server/app.ts";
import { createPendingArchiveCopies } from "../server/archive-copies/archive-copies.ts";
import { createAuth } from "../server/auth.ts";
import { extractPendingContent } from "../server/content/content.ts";
import { connectDatabase } from "../server/db/client.ts";
import { migrateAndGrantPermissions } from "../server/db/migrations.ts";
import { validateInvoices } from "../server/e-invoice/validation.ts";
import { sendPendingForwardings } from "../server/forwarding/forwarding.ts";
import { openImapMailbox } from "../server/mail/imapflow.ts";
import type { OpenImapMailbox } from "../server/mail/polling.ts";
import { smtpServer } from "../server/mail/smtp.ts";
import { testGoogle, testGoogleUser } from "../server/mail/test-google.ts";
import { createTestMailboxes } from "../server/mail/test-mailboxes.ts";
import { testMicrosoft, testUser } from "../server/mail/test-microsoft.ts";
import { createMatchingSuggestions } from "../server/matching/suggestions.ts";
import { createSmtpSender } from "../server/notifications/smtp.ts";
import { runNextImport } from "../server/paperless/run-import.ts";
import { testPaperless } from "../server/paperless/test-paperless.ts";
import { generatePreviews } from "../server/preview/preview.ts";
import { generateThumbnails } from "../server/thumbnails/thumbnails.ts";
import { runWorkflows } from "../server/workflows/execute.ts";
import { POSTFACH_PASSWORT, POSTFACH_UNTERBROCHEN } from "./postfach-zugang.ts";

/*
 * Server für die E2E-Tests: frische Datenbank neben E2E_DATABASE_URL (sie wird gelöscht und neu angelegt, nie auf echte
 * Daten zeigen lassen), eigener Speicher, eigener Port. Der Benutzer aus E2E_DATABASE_URL migriert und legt die
 * App-Rolle <name>_app an (braucht CREATEROLE). Playwright startet ihn vor den Tests.
 */
const basis = process.env.E2E_DATABASE_URL ?? "postgres://belegt:belegt@localhost:5432/belegt_e2e";
const port = Number(process.env.E2E_SERVER_PORT ?? 3185);
const url = new URL(basis);
const name = decodeURIComponent(url.pathname.slice(1));

const adminUrl = new URL(basis);
adminUrl.pathname = "/postgres";
const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
await admin`drop database if exists ${admin(name)} with (force)`;
await admin`create database ${admin(name)}`;
// Getrennte Rollen wie im Betrieb (docs/absicherung.md): Der Server läuft als App-Rolle ohne Eigentum an den Tabellen
const appRolle = `${name}_app`;
await admin.unsafe(`do $$ begin
  if not exists (select 1 from pg_roles where rolname = '${appRolle}') then
    create role "${appRolle}" login nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$`);
await admin.unsafe(`alter role "${appRolle}" password 'e2e-app'`);
await admin.end();
const appUrl = new URL(basis);
appUrl.username = appRolle;
appUrl.password = "e2e-app";

await migrateAndGrantPermissions(basis, appUrl.toString());
const { db } = connectDatabase(appUrl.toString());
const verzeichnis = mkdtempSync(join(tmpdir(), "belegt-e2e-"));
const speicher = dateispeicher({ verzeichnis: () => verzeichnis });
const schluessel = randomBytes(32);
const importOrdner = mkdtempSync(join(tmpdir(), "belegt-e2e-import-"));
// Ein nachgebauter SMTP-Server für Benachrichtigungen und Testmail (e2e/benachrichtigungen.spec.ts); nimmt alles an
const SMTP_PORT = Number(process.env.E2E_SMTP_PORT ?? 3187);
const smtp = new SMTPServer({
  disabledCommands: ["STARTTLS", "AUTH"],
  logger: false,
  onData: (stream, _sitzung, fertig) => {
    stream.resume();
    stream.on("end", () => fertig());
  },
});
await new Promise<void>((ok) => smtp.listen(SMTP_PORT, "127.0.0.1", ok));
const sender = "belegt@e2e.example";
const mail = { sender, sendMail: createSmtpSender({ url: `smtp://127.0.0.1:${SMTP_PORT}?tls=nein`, sender }) };
/**
 * Postfächer: Hosts unter .test sind nachgebaut (e2e/postfach-zugang.ts), damit „Postfach anlegen“ seine Prüfung
 * besteht; alle anderen gehen ins echte Netz. Fehler haben die Form der Fehler von imapflow.
 */
const attrappe = createTestMailboxes();
const schonGeoeffnet = new Set<string>();
/**
 * Nachgebautes Microsoft 365 für Firmenpostfächer (e2e/firmenpostfaecher.spec.ts): „gesperrt“ ist in Exchange nicht
 * freigegeben. Clara fehlt beim Einrichten und ist beim Abgleich danach da: Sie steht in jeder zweiten Liste, gezählt
 * ab dem letzten falschen Geheimnis, mit dem der Test beginnt (sonst zählte ein abgebrochener Lauf mit).
 */
const microsoft = testMicrosoft([]);
const belegschaft = [
  testUser("anna", "Anna Ahorn"),
  testUser("bernd", "Bernd Birke"),
  testUser("gesperrt", "Gesine Gesperrt"),
  testUser("rechnung", "Rechnungseingang"),
];
for (const u of [...belegschaft, testUser("clara")])
  microsoft.postfach(u.mail!, { freigeben: !u.mail!.startsWith("gesperrt") });
for (const gesendet of ["Kunden", "Entwürfe"]) microsoft.postfach("anna@firma.example", { gesendet });
const listen = { anzahl: 0 };
const microsoftAbfragen = (url: string, init: RequestInit) => {
  if (String(init.body).includes("client_secret=falsch")) listen.anzahl = 0;
  if (url.startsWith("https://graph.microsoft.com/") && !url.includes("skiptoken"))
    microsoft.stand.users = listen.anzahl++ % 2 ? [...belegschaft, testUser("clara", "Clara Conrad")] : belegschaft;
  return microsoft.abfragen(url, init);
};
/** Nachgebautes Google Workspace (e2e/firmenpostfaecher-google.spec.ts); der Schlüssel dort ist aus einem anderen Prozess */
const google = testGoogle([testGoogleUser("gerda", "Gerda Google"), testGoogleUser("gustav", "Gustav Google")], {
  jederSchluessel: true,
});
for (const { primaryEmail } of google.stand.users) google.postfach(primaryEmail);
google.einliefern("gerda@firma.example", google.rawEmail(901), ["INBOX", "Label_1"]);
google.einliefern("gerda@firma.example", google.rawEmail(902), ["SPAM"]);
const istWorkspace = (url: string, init: RequestInit) =>
  /^https:\/\/(admin|gmail)\.googleapis\.com\//.test(url) || String(init.body).includes("jwt-bearer");
const oeffnen: OpenImapMailbox = async (zugang) => {
  if (zugang.host === "outlook.office365.com") return microsoft.oeffnen(zugang);
  if (!zugang.host.endsWith(".test")) return openImapMailbox(zugang);
  if (zugang.password !== POSTFACH_PASSWORT)
    throw Object.assign(new Error("Command failed"), {
      authenticationFailed: true,
      serverResponseCode: "AUTHENTICATIONFAILED",
      responseText: "Invalid credentials",
    });
  if (!attrappe.getAccount(zugang.username).folders.has(zugang.folder))
    throw Object.assign(new Error("Command failed"), {
      serverResponseCode: "NONEXISTENT",
      responseText: `Mailbox doesn't exist: ${zugang.folder}`,
    });
  if (zugang.username.startsWith(POSTFACH_UNTERBROCHEN)) {
    if (schonGeoeffnet.has(zugang.username))
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    schonGeoeffnet.add(zugang.username);
  }
  return attrappe.openMailbox(zugang);
};
const auth = createAuth({
  db,
  secret: "e2e-".repeat(8),
  baseURL: process.env.E2E_APP_URL ?? "http://localhost:5185",
  setupCode: "e2e-einrichtungscode",
});
Bun.serve({
  port,
  fetch: createApp({
    db,
    speicher,
    auth,
    encryptionKey: schluessel,
    importDirectory: importOrdner,
    storageDirectory: verzeichnis,
    mail,
    openMailbox: oeffnen,
    invoiceValidation: true,
    // Die Seite, die Belegt im Frame zeigen darf; der Test baut sie im Browser nach (e2e/einbetten.spec.ts)
    embedOrigin: "http://localhost:5199",
    // „Öffnen mit …“: die App fängt der Test im Browser ab (e2e/ansicht.spec.ts)
    openWith: { name: "Office im Browser", url: "https://office.example/oeffnen?datei={url}&name={name}" },
    // Google mit nachgebautem Token-Endpunkt; die Anmeldeseite des Anbieters fängt der Test im Browser ab
    oauth: { google: { clientId: "e2e-client", clientSecret: "e2e-geheim" } },
    fetchRequest: async (url, init) => {
      if (/^https:\/\/(login\.microsoftonline|graph\.microsoft)\.com\//.test(url)) return microsoftAbfragen(url, init);
      if (istWorkspace(url, init)) return google.abfragen(url, init);
      return Response.json({
        access_token: "e2e-access",
        refresh_token: "e2e-refresh",
        id_token: `kopf.${Buffer.from(JSON.stringify({ email: "anna@gmail.example" })).toString("base64url")}.sig`,
      });
    },
  }).fetch,
  maxRequestBodySize: 110 * 1024 * 1024,
});
// Das echte SMTP-Journal, damit ein Test den Umschlag einer Mail bestimmen kann (e2e/zustellungen.spec.ts); es packt auch
// Journalberichte von Exchange aus (e2e/journalbericht.spec.ts)
smtpServer({ db, speicher }, { exchangeReports: true }).listen(
  Number(process.env.E2E_JOURNAL_PORT ?? 3188),
  "127.0.0.1",
);
/**
 * Statt des Workers: ein Lauf nach dem anderen, jede Sekunde. Mit setInterval stapelten sich Läufe, die länger dauern
 * (Texterkennung, Rastern), und ihre Prozesse, bis der Speicher voll war.
 */
function immerWieder(lauf: () => Promise<unknown>) {
  void (async () => {
    for (;;) {
      // Fehler sichtbar lassen: ein stiller Fehler im Worker sieht im Test aus wie eine Zeitüberschreitung
      await lauf().catch((err) => console.error(`E2E-Worker: ${err instanceof Error ? err.message : String(err)}`));
      await Bun.sleep(1000);
    }
  })();
}
// Liest die Inhalte neuer Dokumente
immerWieder(() => extractPendingContent({ db, speicher }));
// Workflows
immerWieder(() => runWorkflows(db));
/** Nachgebauter Empfänger für „Original an Adresse senden“: nimmt mit dem richtigen Token an, sonst 401 */
const empfaengerAbfragen = async (_url: string, init: RequestInit) =>
  new Response(null, { status: new Headers(init.headers).get("authorization") === "Bearer e2e-token" ? 201 : 401 });
immerWieder(() =>
  sendPendingForwardings(
    { db, speicher },
    { schluessel, basisUrl: "http://localhost:5185", abfragen: empfaengerAbfragen },
  ),
);
// Zuordnungsregeln. Gelernte Vorschläge prüft Vitest gegen Postgres; hier tauchten sie je nach Reihenfolge der Specs
// bei Dokumenten anderer Tests auf
immerWieder(() => createMatchingSuggestions(db));
// Vorschaubilder
immerWieder(() => generateThumbnails({ db, speicher }));
// Durchsuchbare PDFs von Scans (mit Tesseract), einer je Lauf
immerWieder(() => createPendingArchiveCopies({ db, speicher }, { batchSize: 1 }));
// Ein nachgebauter Vorschau-Dienst: macht aus jeder Office-Datei ein PDF mit ihrem Namen beim Dienst
const vorschauAbfragen = async (_url: string, init: RequestInit) => {
  const datei = (init.body as FormData).get("files") as File;
  const pdf = await PDFDocument.create();
  pdf
    .addPage()
    .drawText(`Ansicht von ${datei.name}`, { x: 50, y: 700, font: await pdf.embedFont(StandardFonts.Helvetica) });
  return new Response(new Uint8Array(await pdf.save()));
};
/**
 * Nachgebauter KoSIT-Validator: eine Rechnungsnummer mit „UNGUELTIG“ lehnt er ab (BR-CO-15), alles andere nimmt er an;
 * das Szenario nach der Syntax wie in conf/scenarios.xml der KoSIT-Konfiguration für XRechnung
 */
const validatorAbfragen = async (_url: string, init: RequestInit) => {
  const ungueltig = String(init.body).includes("UNGUELTIG");
  const szenario = String(init.body).includes("CrossIndustryInvoice")
    ? "EN16931 (CII)"
    : "EN16931 XRechnung (UBL Invoice)";
  const meldung = ungueltig
    ? '<rep:message level="error" code="BR-CO-15">[BR-CO-15]-Invoice total amount with VAT (BT-112) = Invoice total amount without VAT (BT-109) + Invoice total VAT amount (BT-110).</rep:message>'
    : "";
  return new Response(
    `<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1" xmlns:s="http://www.xoev.de/de/validator/framework/1/scenarios"><rep:scenarioMatched><s:scenario><s:name>${szenario}</s:name></s:scenario><rep:validationStepResult id="val-sch.1" valid="${!ungueltig}">${meldung}</rep:validationStepResult></rep:scenarioMatched><rep:assessment>${ungueltig ? "<rep:reject/>" : "<rep:accept/>"}</rep:assessment></rep:report>`,
    { status: ungueltig ? 406 : 200 },
  );
};
immerWieder(() => validateInvoices({ db, speicher }, "http://validator.invalid", { fetchRequest: validatorAbfragen }));
immerWieder(() => generatePreviews({ db, speicher }, "http://vorschau.invalid", { abfragen: vorschauAbfragen }));
// Ein nachgebautes Sprachmodell: schlägt für Dateien mit „ki-“ im Namen einen Geschäftsbrief vor, sonst nichts Brauchbares
const kiAbfragen = async (_url: string, init: RequestInit) => {
  const nachricht = JSON.parse(String(init.body)).messages.at(-1).content as string;
  const vorschlag = nachricht.includes("Dateiname: ki-")
    ? {
        art: "geschaeftsbrief",
        entstanden: "2026-09-15",
        titel: "Angebot Werkstatt",
        korrespondent: "Werkstatt Beispiel",
        begruendung: "Ein Angebot ist ein Geschäftsbrief.",
      }
    : "kein JSON";
  return Response.json({ message: { content: typeof vorschlag === "string" ? vorschlag : JSON.stringify(vorschlag) } });
};
immerWieder(() =>
  createAiSuggestions(
    db,
    { url: "http://ki.invalid", modell: "e2e-modell" },
    // Der nachgebaute Vorschau-Dienst oben läuft: alte Office-Formate warten auf ihre Ansicht
    { abfragen: kiAbfragen, vorschau: true },
  ),
);
// Ein nachgebautes Paperless-ngx für den Umzug (e2e/umzug.spec.ts); Inhalte, die der Worker nicht lesen muss
const PAPERLESS_PORT = Number(process.env.E2E_PAPERLESS_PORT ?? 3186);
await testPaperless({
  port: PAPERLESS_PORT,
  token: "e2e-paperless-token",
  tags: [
    { id: 1, name: "Strom" },
    { id: 2, name: "Bank" },
  ],
  correspondents: [{ id: 1, name: "Stadtwerke Beispiel" }],
  document_types: [{ id: 1, name: "Rechnung" }],
  documents: [
    {
      id: 1,
      title: "Strom März",
      correspondent: 1,
      document_type: 1,
      tags: [1],
      created: "2026-03-01",
      original_file_name: "paperless-strom.bin",
      original: new TextEncoder().encode("Paperless E2E Strom"),
    },
    {
      id: 2,
      title: "Kontoauszug",
      tags: [2],
      created: "2026-03-31",
      original_file_name: "paperless-konto.bin",
      original: new TextEncoder().encode("Paperless E2E Konto"),
    },
  ],
});
// Statt des Workers: Importe aus Paperless-ngx
immerWieder(() => runNextImport({ db, speicher }, { key: schluessel, importDirectory: importOrdner }));
console.log(`E2E-Server auf Port ${port}`);
