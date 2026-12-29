import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import PostalMime from "postal-mime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen } from "../test-zugaenge.ts";
import { ingestMail } from "./mail-import.ts";
import { createMailboxSource, pollMailbox } from "./polling.ts";
import { smtpServer } from "./smtp.ts";
import { longTextWithAttachment, UNPARSABLE, UNSTORABLE, withAttachment } from "./test-unreadable-mail.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const ALL = [...UNPARSABLE, ...UNSTORABLE].map(([name, raw]) => [name, raw] as const);

/*
 * Maßgeblich ist das Original: Mails, die sich nicht zerlegen lassen oder deren Angaben nicht in die Datenbank passen,
 * werden trotzdem archiviert, auf jedem Weg.
 */
describe.skipIf(!testDatenbankUrl)("Mails, die sich nicht zerlegen lassen, werden trotzdem archiviert", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let token: string;
  let port: number;
  let journal: ReturnType<typeof smtpServer>;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    token = await tokenAnlegen(t, owner, "schreiben");
    journal = smtpServer(t);
    await new Promise<void>((ok) => journal.listen(0, "127.0.0.1", ok));
    port = (journal.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    if (journal) await new Promise<void>((ok) => journal.close(ok));
    await t?.aufraeumen();
  });

  const send = (raw: Uint8Array) =>
    nodemailer
      .createTransport({ host: "127.0.0.1", port, ignoreTLS: true, auth: { user: "journal", pass: token } })
      .sendMail({ envelope: { from: "a@example.org", to: ["b@example.org"] }, raw: Buffer.from(raw) });
  const view = async (id: string) => (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();
  const original = async (id: string) =>
    sha(new Uint8Array(await (await t.anfrage(`/api/dokumente/${id}/datei`, {}, owner)).arrayBuffer()));
  const idOf = async (raw: Uint8Array) =>
    (await t.sql`select id from dokumente where sha256 = ${sha(raw)}`)[0]?.id as string | undefined;

  it.each(UNPARSABLE)("%s: Original vollständig, Kopf soweit lesbar, Hinweis im Log", async (_name, make, betreff) => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const raw = make();
    const { id } = await ingestMail(t, raw, "mail", "test");
    expect(await original(id)).toBe(sha(raw));
    expect(await view(id)).toMatchObject({ von: "anna@example.org", betreff, text: "", anhaenge: [] });
    expect(log.mock.calls.flat().join()).toContain(id);
    // Der Hinweis nennt nichts aus der Mail
    expect(log.mock.calls.flat().join()).not.toContain("anna@");
    log.mockRestore();
  });

  it.each(UNSTORABLE)("%s: Original vollständig, die übrigen Angaben bleiben", async (_name, make, fields) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const raw = make();
    const { id } = await ingestMail(t, raw, "mail", "test");
    expect(await original(id)).toBe(sha(raw));
    expect(await view(id)).toMatchObject(fields);
    vi.restoreAllMocks();
  });

  it("behält von sehr viel Text den Anfang, durchsuchbar", async () => {
    const [, make] = UNSTORABLE.find(([name]) => name === "mit sehr viel Text")!;
    const raw = make();
    const { id } = await ingestMail(t, raw, "mail", "test");
    const { text } = await view(id);
    const first = text.split(" ")[0];
    expect(Buffer.from(raw).toString()).toContain(`\r\n\r\n${first} `);
    expect(await (await t.anfrage(`/api/dokumente?suche=${first}`, {}, owner)).json()).toMatchObject([{ id }]);
  });

  it("lässt sich mit viel Text einordnen und ordnen", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { id } = await ingestMail(t, longTextWithAttachment(), "mail", "test");
    // Reserve im Suchindex (höchstens 1 MB) für Titel, Tags, Korrespondent und Felder, die später dazukommen
    const [index] = await t.sql`
      select pg_column_size(to_tsvector('german', text)) as size from suchtexte where dokument_id = ${id}`;
    expect(index!.size).toBeLessThan(800_000);
    vi.restoreAllMocks();
    expect(await view(id)).toMatchObject({ von: "anna@example.org", anhaenge: [{ dateiname: "plan.txt" }] });
    const post = (path: string, body: unknown) =>
      t.anfrage(
        path,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        owner,
      );
    const titel = Array.from({ length: 20 }, (_, i) => `Wort${i}-Teil${i}`).join(" ");
    const classified = await post(`/api/dokumente/${id}/einordnung`, {
      art: "frei",
      entstanden: "2026-01-01",
      titel,
      korrespondent: "Neuer Korrespondent",
    });
    expect(classified.status).toBe(201);
    const tag = await (await post("/api/tags", { name: "Neuer Tag" })).json();
    expect((await post(`/api/dokumente/${id}/ordnung`, { tagsHinzu: [tag.id] })).status).toBe(200);
  });

  it("behält Kopf und Anhänge, wenn nur der Text nicht in die Datenbank passt", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    await t.sql`create function kein_text() returns trigger language plpgsql as
      $$ begin if new.text <> '' then raise exception 'zu gross' using errcode = '54000'; end if; return new; end $$`;
    await t.sql`create trigger kein_text before insert on mails for each row execute function kein_text()`;
    try {
      const { id } = await ingestMail(t, withAttachment("Kurzer Text"), "mail", "test");
      expect(await view(id)).toMatchObject({
        von: "anna@example.org",
        text: "",
        anhaenge: [{ dateiname: "plan.txt" }],
      });
      expect(log.mock.calls.flat().join()).toContain(id);
    } finally {
      await t.sql`drop trigger kein_text on mails`;
      await t.sql`drop function kein_text()`;
      vi.restoreAllMocks();
    }
  });

  it("zeigt eine Mail mit sehr vielen Verweisen, samt Unterhaltung", async () => {
    const references = Array.from({ length: 700 }, (_, i) =>
      Array.from({ length: 100 }, (_, j) => `<${i}.${j}@x>`).join(" "),
    );
    const raw = (lines: string) => new TextEncoder().encode(`From: anna@example.org\r\n${lines}\r\n\r\nText`);
    const first = await ingestMail(t, raw("Message-ID: <5.5@x>\r\nSubject: Erste"), "mail", "test");
    const { id } = await ingestMail(t, raw(`References: ${references.join("\r\n ")}`), "mail", "test");
    const { unterhaltung } = await view(id);
    expect(unterhaltung.map((u: { dokumentId: string }) => u.dokumentId).sort()).toEqual([first.id, id].sort());
  });

  it.each(ALL)("SMTP-Journal quittiert eine Mail %s, mit Zustellung", async (_name, make) => {
    const raw = make();
    await send(raw);
    // Zeilenenden und Punkte setzt SMTP um; darum zählt die Zustellung am Dokument aus der Antwort
    const id = (await send(raw)).response.split(" ").pop()!;
    expect(await (await t.anfrage(`/api/dokumente/${id}/zustellungen`, {}, owner)).json()).toHaveLength(1);
  });

  it("holt ein Postfach weiter ab, auch wenn solche Mails dazwischen liegen", async () => {
    const box = await createMailboxSource(
      t.db,
      t.schluessel,
      { name: "Box", host: "h", port: 993, tls: true, benutzer: "b", passwort: "p", ordner: "INBOX", art: "imap" },
      "test",
    );
    const last = new TextEncoder().encode("Subject: Danach\r\n\r\nText");
    const messages = [...ALL.map(([, make]) => make()), last];
    const result = await pollMailbox(t, t.schluessel, box.id, async () => ({
      uidValidity: 1,
      async *messagesAfter() {
        for (const [i, roh] of messages.entries()) yield { uid: i + 1, raw: roh };
      },
      einzeln: async () => "weg",
      vorhandene: async () => [],
      async close() {},
    }));
    expect(result.fehler).toBeNull();
    expect(result.neu + result.doppelt).toBe(messages.length);
    const [row] = await t.sql`select letzte_uid from quellen where id = ${box.id}`;
    expect(Number(row!.letzte_uid)).toBe(messages.length);
  });

  it("importiert eine .eml und ein MBOX-Archiv mit solchen Mails ganz", async () => {
    const upload = async (bytes: Uint8Array, name: string) => {
      const form = new FormData();
      form.append("datei", new File([Buffer.from(bytes)], name));
      return t.anfrage("/api/mails", { method: "POST", body: form }, owner);
    };
    const single = ALL[0]![1]();
    const res = await upload(new Uint8Array([...single, 10]), "tief.eml");
    expect(res.status).toBe(201);

    const mbox = Buffer.concat(
      [...ALL.map(([, make]) => make()), new TextEncoder().encode("Subject: Zuletzt\r\n\r\nText")].flatMap((raw) => [
        Buffer.from("From a@example.org Tue Nov  3 08:12:04 2026\r\n"),
        Buffer.from(raw),
        Buffer.from("\r\n\r\n"),
      ]),
    );
    const archive = await upload(mbox, "archiv.mbox");
    expect(archive.status).toBe(201);
    const { neu, doppelt } = await archive.json();
    expect(neu.length + doppelt.length).toBe(ALL.length + 1);
  }, 180_000);

  it("archiviert ohne Angaben, wenn die Datenbank auch die gekürzten ablehnt", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    await t.sql`create function ablehnen() returns trigger language plpgsql as
      $$ begin raise exception 'Wert' using errcode = '22P05'; end $$`;
    await t.sql`create trigger ablehnen before insert on mails for each row when (new.betreff <> '') execute function ablehnen()`;
    const raw = new TextEncoder().encode("From: anna@example.org\r\nSubject: Unbekannt\r\n\r\nText\r\n");
    try {
      const { id } = await ingestMail(t, raw, "mail", "test");
      expect(await original(id)).toBe(sha(raw));
      expect(await view(id)).toMatchObject({ von: null, an: [], betreff: "", text: "", anhaenge: [] });
      expect(log.mock.calls.flat().join()).toContain(id);
    } finally {
      await t.sql`drop trigger ablehnen on mails`;
      await t.sql`drop function ablehnen()`;
      log.mockRestore();
    }
    expect(await t.sql`select * from belegt_integrity_problems(100)`).toEqual([]);
  });

  it("versucht es bei knappem Arbeitsspeicher später erneut, statt ohne Angaben zu archivieren", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const raw = new TextEncoder().encode("Subject: Speicher knapp\r\n\r\nText\r\n");
    const parse = vi.spyOn(PostalMime, "parse");
    try {
      parse.mockRejectedValueOnce(new RangeError("Array buffer allocation failed"));
      await expect(send(raw)).rejects.toMatchObject({ responseCode: 451 });
      expect(await view((await send(raw)).response.split(" ").pop()!)).toMatchObject({ text: "Text" });
      // Zu tief verschachtelt ist auch ein RangeError, ändert sich aber beim nächsten Versuch nicht
      parse.mockRejectedValueOnce(new RangeError("Maximum call stack size exceeded"));
      const deep = new TextEncoder().encode("Subject: Tief\r\n\r\nText\r\n");
      expect(await view((await ingestMail(t, deep, "mail", "test")).id)).toMatchObject({ betreff: "Tief" });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("lehnt bei einem vorübergehenden Fehler weiter ab und speichert nichts, der Mailserver versucht es erneut", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const save = t.speicher.speichern;
    const raw = new TextEncoder().encode("Subject: Speicher weg\r\n\r\nText\r\n");
    t.speicher.speichern = async () => {
      throw Object.assign(new Error("Platte voll"), { code: "ENOSPC" });
    };
    try {
      await expect(send(raw)).rejects.toMatchObject({ responseCode: 451 });
    } finally {
      t.speicher.speichern = save;
      vi.restoreAllMocks();
    }
    expect(await idOf(raw)).toBeUndefined();

    // Ein Fehler der Datenbank, der nichts mit den Angaben zu tun hat: kein zweiter Versuch mit leeren Angaben
    await t.sql`create function stoerung() returns trigger language plpgsql as
      $$ begin raise exception 'Verbindung weg' using errcode = '57P01'; end $$`;
    await t.sql`create trigger stoerung before insert on mails for each row execute function stoerung()`;
    try {
      await expect(ingestMail(t, raw, "mail", "test")).rejects.toThrow();
    } finally {
      await t.sql`drop trigger stoerung on mails`;
      await t.sql`drop function stoerung()`;
    }
    expect(await idOf(raw)).toBeUndefined();
  });
});
