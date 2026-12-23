import type { AddressInfo } from "node:net";
import PostalMime from "postal-mime";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { kettePruefen } from "../pruefung/kette.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { type NotificationEnvironment, sendNotifications } from "./notify.ts";
import { createSmtpSender, notificationMailFromEnv } from "./smtp.ts";

/*
 * Benachrichtigungen gegen Postgres und einen nachgebauten SMTP-Server (smtp-server): jede Art auslösen, entprellen,
 * keine Inhalte von Dokumenten, kein Versand ohne Einstellung.
 */

interface ReceivedMail {
  recipients: string[];
  subject: string;
  text: string;
  username?: string;
}

const SMTP_PASSWORD = "smtp-geheimnis-42";

async function createSmtpMock() {
  const received: ReceivedMail[] = [];
  const server = new SMTPServer({
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authOptional: false,
    logger: false,
    onAuth: (auth, _s, done) =>
      auth.username === "belegt" && auth.password === SMTP_PASSWORD
        ? done(null, { user: auth.username })
        : done(new Error("Anmeldung abgelehnt")),
    onData(stream, session, done) {
      const chunks: Buffer[] = [];
      stream.on("data", (b: Buffer) => chunks.push(b));
      stream.on("end", async () => {
        const mail = await PostalMime.parse(Buffer.concat(chunks));
        received.push({
          recipients: session.envelope.rcptTo.map((result) => result.address),
          subject: mail.subject ?? "",
          text: mail.text ?? "",
          username: session.user as string | undefined,
        });
        done();
      });
    },
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.server.address() as AddressInfo).port;
  return { received, port, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

describe("Versand aus der Umgebung", () => {
  it("schickt ohne MAIL_SMTP_URL nichts und nimmt den Absender aus BETTER_AUTH_URL", () => {
    expect(notificationMailFromEnv({ BETTER_AUTH_URL: "https://belegt.firma.de" })).toBeUndefined();
    expect(
      notificationMailFromEnv({
        MAIL_SMTP_URL: "smtp://belegt@mail.firma.de:587",
        BETTER_AUTH_URL: "https://belegt.firma.de",
      })?.sender,
    ).toBe("belegt@belegt.firma.de");
  });
});

describe.skipIf(!testDatenbankUrl)("Benachrichtigungen gegen Postgres und SMTP", () => {
  let app: Awaited<ReturnType<typeof testApp>>;
  let smtp: Awaited<ReturnType<typeof createSmtpMock>>;
  let environment: NotificationEnvironment;
  let owner: string;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const time = (hours = 0) => ({ now: new Date(Date.now() + hours * 3_600_000), today });
  const json = (method: string, body: unknown) => ({
    method: method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const allEnabled = {
    backup: { an: true, tage: 2 },
    postfach: { an: true, tage: 1 },
    kette: { an: true },
    loeschung: { an: true },
    fristen: { an: true },
    eingang: { an: true, anzahl: 1 },
    workflow: { an: true },
  };
  async function upload(name: string, text: string) {
    const form = new FormData();
    form.append("datei", new File([new TextEncoder().encode(`%PDF-1.7\n% ${text}\n`)], name));
    return (await (await app.anfrage("/api/dokumente", { method: "POST", body: form }, owner)).json()) as {
      id: string;
    };
  }

  beforeAll(async () => {
    smtp = await createSmtpMock();
    const sendMail = createSmtpSender({
      url: `smtp://belegt@127.0.0.1:${smtp.port}?tls=nein`,
      password: SMTP_PASSWORD,
      sender: "belegt@belegt.example",
    });
    app = await testApp({ mail: { sendMail, sender: "belegt@belegt.example" } });
    environment = { db: app.db, sendMail, baseUrl: "http://localhost:3000" };
    owner = (await app.registrieren("anna@example.org")).cookie;
  });
  afterAll(async () => {
    await app?.aufraeumen();
    await smtp?.close();
  });
  beforeEach(() => {
    smtp.received.length = 0;
  });

  it("verwaltet die Einstellungen nur als Inhaber und schickt eine Testmail", async () => {
    const taxAdvisor = await zugangAnlegen(app, owner, "kanzlei@example.org", { rolle: "steuerberatung" });
    expect((await app.anfrage("/api/benachrichtigungen", {}, taxAdvisor)).status).toBe(403);
    const settingsResponse = await (await app.anfrage("/api/benachrichtigungen", {}, owner)).json();
    expect(settingsResponse).toMatchObject({ eingerichtet: true, absender: "belegt@belegt.example", gesendet: [] });
    expect(settingsResponse.einstellungen.anlaesse.eingang).toEqual({ an: false, anzahl: 50 });
    // Adresse und Passwort des SMTP-Servers nennt keine Antwort
    expect(JSON.stringify(settingsResponse)).not.toContain(SMTP_PASSWORD);
    expect(JSON.stringify(settingsResponse)).not.toContain(String(smtp.port));

    const invalid = await app.anfrage(
      "/api/benachrichtigungen",
      json("PUT", { anlaesse: allEnabled, anInhaber: true, weitereEmpfaenger: ["keine-adresse"] }),
      owner,
    );
    expect(invalid.status).toBe(400);
    const saved = await app.anfrage(
      "/api/benachrichtigungen",
      json("PUT", { anlaesse: allEnabled, anInhaber: true, weitereEmpfaenger: ["IT@example.org"] }),
      owner,
    );
    expect(await saved.json()).toMatchObject({ weitereEmpfaenger: ["it@example.org"] });
    expect(
      await app.sql`select actor from audit_log where table_name = 'benachrichtigung_einstellungen' order by seq desc limit 1`,
    ).toEqual([{ actor: "nutzer:anna@example.org" }]);

    const test = await app.anfrage("/api/benachrichtigungen/test", { method: "POST" }, owner);
    expect(await test.json()).toEqual({ empfaenger: ["anna@example.org", "it@example.org"] });
    expect(smtp.received).toEqual([
      expect.objectContaining({
        recipients: ["anna@example.org", "it@example.org"],
        subject: "Belegt: Testmail",
        username: "belegt",
      }),
    ]);
    expect(smtp.received[0]!.text).toContain("http://localhost:3000/benachrichtigungen");
    const log = (await (await app.anfrage("/api/benachrichtigungen", {}, owner)).json()).gesendet;
    expect(log).toEqual([expect.objectContaining({ anlass: "test", ok: true, betreff: "Belegt: Testmail" })]);
  });

  it("meldet jede Art, an die Richtigen und ohne Inhalte von Dokumenten, und entprellt", async () => {
    // Backup fehlgeschlagen; den Stand schreibt sonst der Backup-Container als Eigentümer
    await app.sql`insert into backup_status (am, art, ok, meldung) values (now() - interval '3 days', 'backup', true, ''),
      (now() - interval '1 hour', 'backup', false, 'restic: Repository nicht erreichbar')`;
    // Postfach seit Tagen nicht abgerufen
    await app.sql`insert into quellen (name, host, benutzer, ciphertext, erstellt_am, letzter_fehler)
      values ('Rechnungen', 'imap.example.org', 'r', '\\x00', now() - interval '3 days', 'Anmeldung abgelehnt')`;
    // Eine Aktion im Postfach (verschieben) ist fehlgeschlagen; die Mail dazu ohne echtes .eml, an den Triggern vorbei
    const mail = await upload("mail.eml", "mail");
    await app.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`with q as (select id from quellen where name = 'Rechnungen'),
        m as (insert into postfach_mails (quelle_id, dokument_id, sha256, ordner, uid_validity, uid, archiviert_am)
              select q.id, ${mail.id}, 'x', 'INBOX', 1, 1, now() from q returning id, quelle_id)
        insert into postfach_aktionen (postfach_mail_id, quelle_id, dokument_id, aktion, ordner, ergebnis, meldung)
        select m.id, m.quelle_id, ${mail.id}, 'verschieben', 'INBOX', 'fehler', 'Ordner fehlt' from m`;
    });
    // Löschantrag der Inhaberin: wartet auf die Steuerberatung, nicht auf sie selbst
    const oldDocument = await upload("vertrag-mueller-geheim.pdf", "Geheimer Vertragstext");
    await app.anfrage(
      `/api/dokumente/${oldDocument.id}/einordnung`,
      json("POST", { art: "beleg", entstanden: "2010-03-01", titel: "Vertrag Müller vertraulich" }),
      owner,
    );
    expect((await app.anfrage(`/api/dokumente/${oldDocument.id}/loeschung`, { method: "POST" }, owner)).status).toBe(
      201,
    );
    // Frist in den nächsten 30 Tagen
    const expiringDocument = await upload("frist-bald.pdf", "bald");
    const inTenDays = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await app.anfrage(
      `/api/dokumente/${expiringDocument.id}/einordnung`,
      json("POST", { art: "freiwillig", entstanden: today, freiwilligBis: inTenDays, titel: "Titel bleibt intern" }),
      owner,
    );
    // Eingang über der Schwelle (1): zwei offene Dokumente
    await upload("offen-1.pdf", "eins");
    await upload("offen-2.pdf", "zwei");
    // Ein fehlgeschlagener Workflow
    await app.sql`insert into workflow_laeufe (workflow_id, workflow_name, dokument_id, ausloeser, ergebnis, fehler)
      values (gen_random_uuid(), 'Stromrechnungen', ${expiringDocument.id}, 'eingang', 'fehler', 'Tag fehlt')`;
    // Und eine Weitergabe, bei der Belegt aufgegeben hat
    await app.sql`insert into weitergaben (workflow_id, workflow_name, position, dokument_id, stand, versuche, letzter_versuch, fehler)
      values (gen_random_uuid(), 'An Buchhaltung', 0, ${expiringDocument.id}, 'fehlgeschlagen', 1, now(), 'Antwort 401')`;
    // Ein Befund in der Kette: eine Zeile an den Triggern vorbei geändert (braucht einen Superuser)
    await app.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update dokumente set dateiname = 'gefaelscht.pdf' where id = ${expiringDocument.id}`;
    });
    // Gemeldet wird der letzte gespeicherte Lauf der Prüfung, nicht eine eigene
    await kettePruefen(app.db, "system:worker");

    const result = await sendNotifications(environment, time());
    const subjects = smtp.received.map((m) => m.subject).sort();
    expect(subjects).toEqual(
      [
        "Belegt: 1 Frist endet in den nächsten 30 Tagen",
        "Belegt: 1 Löschantrag wartet auf dich",
        "Belegt: 2 Workflow-Läufe fehlgeschlagen",
        "Belegt: 3 Dokumente im Eingang",
        "Belegt: Aktion im Postfach „Rechnungen“ fehlgeschlagen",
        "Belegt: keine aktuelle Sicherung",
        "Belegt: Postfach „Rechnungen“ nicht abgerufen",
        "Belegt: Prüfung der Kette mit Befund",
        "Belegt: Sicherung fehlgeschlagen",
      ].sort(),
    );
    expect(result).toEqual({ sent: 9, failed: 0, deduplicated: 0 });
    const recipients = (subject: string) => smtp.received.find((m) => m.subject.includes(subject))!.recipients;
    expect(recipients("Löschantrag")).toEqual(["kanzlei@example.org"]);
    expect(recipients("Sicherung")).toEqual(["anna@example.org", "it@example.org"]);
    // Zahlen, Namen von Postfach und Workflow, Archivnummern und Links; keine Inhalte
    const allContent = smtp.received.map((m) => `${m.subject}\n${m.text}`).join("\n");
    for (const content of [
      "vertrag-mueller",
      "Vertrag Müller",
      "Geheimer",
      "Titel bleibt intern",
      "frist-bald",
      "offen-1",
    ])
      expect(allContent).not.toContain(content);
    expect(allContent).toMatch(/ASN \d+/);
    expect(allContent).toContain("http://localhost:3000/fristen");
    // Eine freiwillige Frist (etwa eine Garantie) ist eine Erinnerung, kein Hinweis aufs Löschen
    const retentionMail = smtp.received.find((m) => m.subject.includes("Frist"))!.text;
    expect(retentionMail).toContain("Freiwillige Frist, etwa Garantie oder Kündigung");
    expect(retentionMail).not.toContain("Danach lassen sie sich löschen");
    expect(allContent).toContain("Stromrechnungen");
    expect(allContent).not.toContain(SMTP_PASSWORD);

    // Gleicher Zustand: nicht noch einmal, auch nicht nach 23 Stunden
    expect(await sendNotifications(environment, time(23))).toEqual({ sent: 0, failed: 0, deduplicated: 9 });
    expect(smtp.received).toHaveLength(9);
    // Nach einem Tag erinnert Belegt an, was noch gilt; die Fristen kommen erst nach einer Woche wieder
    smtp.received.length = 0;
    await sendNotifications(environment, time(25));
    expect(smtp.received.map((m) => m.subject)).not.toContain("Belegt: 1 Frist endet in den nächsten 30 Tagen");
    expect(smtp.received.length).toBeGreaterThan(0);
    // Ein neuer Zustand geht sofort hinaus: ein zweiter Fehlschlag der Sicherung
    smtp.received.length = 0;
    await app.sql`insert into backup_status (art, ok, meldung) values ('restore_check', false, 'Prüfung mit Befunden')`;
    await sendNotifications(environment, time(25));
    expect(smtp.received.map((m) => m.subject)).toEqual(["Belegt: Test-Restore fehlgeschlagen"]);

    // Das Protokoll wächst nur an und steht im Audit-Log
    const [entry] = await app.sql`select id from benachrichtigungen order by id limit 1`;
    await expect(app.sql`update benachrichtigungen set ok = false where id = ${entry!.id}`).rejects.toThrow();
    await expect(app.sql`delete from benachrichtigungen`).rejects.toThrow();
    expect(
      (await app.sql`select count(*)::int as n from audit_log where table_name = 'benachrichtigungen'`)[0],
    ).toMatchObject({ n: expect.any(Number) });
  });

  it("schickt nichts für ausgeschaltete Anlässe und protokolliert einen gescheiterten Versand", async () => {
    await app.anfrage(
      "/api/benachrichtigungen",
      json("PUT", {
        anlaesse: Object.fromEntries(Object.entries(allEnabled).map(([k, v]) => [k, { ...v, an: false }])),
        anInhaber: true,
        weitereEmpfaenger: [],
      }),
      owner,
    );
    expect(await sendNotifications(environment, time(200))).toEqual({ sent: 0, failed: 0, deduplicated: 0 });
    expect(smtp.received).toEqual([]);

    // Falsches Passwort: der Versuch steht mit Fehler im Protokoll, das Passwort nirgends
    await app.anfrage(
      "/api/benachrichtigungen",
      json("PUT", { anlaesse: allEnabled, anInhaber: true, weitereEmpfaenger: [] }),
      owner,
    );
    const wrongPassword = createSmtpSender({
      url: `smtp://belegt@127.0.0.1:${smtp.port}?tls=nein`,
      password: "falsches-geheimnis",
      sender: "belegt@belegt.example",
    });
    const result = await sendNotifications({ ...environment, sendMail: wrongPassword }, time(400));
    expect(result.failed).toBeGreaterThan(0);
    const errors = await app.sql`select fehler from benachrichtigungen where not ok`;
    expect(errors.length).toBe(result.failed);
    expect(JSON.stringify(errors)).not.toContain("falsches-geheimnis");
    // Nach einem Fehlschlag frühestens nach einer Stunde wieder
    expect((await sendNotifications({ ...environment, sendMail: wrongPassword }, time(400.5))).failed).toBe(0);
  });
});

describe.skipIf(!testDatenbankUrl)("Ohne Versand", () => {
  let app: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    app = await testApp();
  });
  afterAll(() => app?.aufraeumen());

  it("meldet, dass nichts eingerichtet ist, und schickt keine Testmail", async () => {
    const { cookie } = await app.registrieren("anna@example.org");
    expect(await (await app.anfrage("/api/benachrichtigungen", {}, cookie)).json()).toMatchObject({
      eingerichtet: false,
      absender: null,
    });
    expect((await app.anfrage("/api/benachrichtigungen/test", { method: "POST" }, cookie)).status).toBe(503);
    expect(await app.sql`select 1 from benachrichtigungen`).toHaveLength(0);
  });
});
