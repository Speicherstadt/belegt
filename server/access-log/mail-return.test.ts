import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testJmapStore } from "../mail/test-jmap-store.ts";
import { createTestMailboxes, rawEmail } from "../mail/test-mailboxes.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";

/* Eine ins Postfach zurückgelegte Mail verlässt das Archiv: ein Zugriff, eingetragen, bevor sie hinausgeht */
describe.skipIf(!testDatenbankUrl)("Zugriffsprotokoll beim Zurücklegen einer Mail", () => {
  const p = createTestMailboxes();
  const j = testJmapStore();
  const FOLDER = "Aus dem Archiv";
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const send = (path: string, body: unknown, method = "POST") =>
    t.anfrage(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, cookie);
  async function source(benutzer: string, more: object = {}): Promise<string> {
    const input = { name: benutzer, host: "imap.example.org", benutzer, passwort: "geheim-123", ...more };
    const { id } = (await (await send("/api/quellen", input)).json()) as { id: string };
    await t.abrufeAbwarten(id);
    return id;
  }
  async function archive(raw: Uint8Array): Promise<string> {
    const form = new FormData();
    form.set("datei", new File([new Uint8Array(raw)], "mail.eml"));
    const res = await t.anfrage("/api/mails", { method: "POST", body: form }, cookie);
    return ((await res.json()) as { neu: string[] }).neu[0]!;
  }
  const giveBack = async (id: string, quelleId: string, ordner?: string) => {
    const res = await send(`/api/dokumente/${id}/zuruecklegen`, { quelleId, ordner });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const inFolder = (user: string) => p.getAccount(user).folders.get(FOLDER)?.messages.size ?? 0;
  const accesses = () => t.sql`select art, dokument_id, user_id is not null as person from zugriffe order by id`;
  const attempts = (id: string) =>
    t.sql`select ergebnis, meldung, beendet_am is not null as beendet from zurueckgelegte_mails where dokument_id = ${id}`;

  beforeAll(async () => {
    t = await testApp({ openMailbox: p.openMailbox, fetchRequest: j.abfragen });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());
  beforeEach(async () => {
    await send("/api/zugriffsprotokoll", { an: true, tage: 30 }, "PUT");
    await t.sql`delete from zugriffe`;
  });

  it("trägt es einmal ein, ohne das Postfach zu nennen; lag sie schon dort, ging nichts hinaus", async () => {
    const user = "ziel@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(1, "zugriff"));
    expect((await giveBack(id, quelle)).status).toBe(201);
    const entry = { art: "zurueckgelegt", dokument_id: id, person: true };
    expect(await accesses()).toEqual([entry]);
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "vorhanden" });
    expect(await accesses()).toEqual([entry]);
    const list = await (await t.anfrage(`/api/zugriffe?dokument=${id}`, {}, cookie)).text();
    expect(list).toContain('"zurueckgelegt"');
    expect(list).not.toContain(user);
    expect(list).not.toContain(FOLDER);
  });

  it("JMAP: trägt es ebenso ein", async () => {
    const quelle = await source("jmap@example.org", { art: "jmap", host: "jmap.example.org" });
    const id = await archive(rawEmail(2, "zugriff"));
    expect((await giveBack(id, quelle)).status).toBe(201);
    expect((await accesses()).map((z) => z.art)).toEqual(["zurueckgelegt"]);
  });

  it("trägt nichts ein, wenn nichts hinausging: Rückfrage, gesperrter Ordner, keine Verbindung", async () => {
    const user = "abgelehnt@example.org";
    const quelle = await source(user);
    const bcc = await archive(Buffer.concat([Buffer.from("Bcc: geheim@example.org\r\n"), rawEmail(3, "zugriff")]));
    expect((await giveBack(bcc, quelle)).body).toMatchObject({ grund: "blindkopien" });
    const id = await archive(rawEmail(4, "zugriff"));
    p.getAccount(user).ordnerFehler.set("INBOX", new Error("ECONNREFUSED"));
    const refused = await giveBack(id, quelle);
    expect(refused.status).toBe(502);
    p.getAccount(user).ordnerFehler.clear();
    await send(`/api/quellen/${quelle}/aktion`, { aktion: "loeschen", loeschenBestaetigt: true });
    expect((await giveBack(id, quelle, "INBOX")).status).toBe(409);
    expect(await accesses()).toEqual([]);
  });

  it("behält den Eintrag, wenn die Verbindung beim Ablegen abbricht: Die Mail kann angekommen sein", async () => {
    const user = "abbruch@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(5, "zugriff"));
    p.getAccount(user).disconnectAfterAction = true;
    expect((await giveBack(id, quelle)).status).toBe(502);
    expect((await accesses()).map((z) => z.art)).toEqual(["zurueckgelegt"]);
  });

  it("legt ohne Eintrag nichts ab, sagt es und schließt den Versuch, damit der nächste gleich geht", async () => {
    const user = "ohne-eintrag@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(6, "zugriff"));
    await t.sql`alter table zugriffe rename to zugriffe_weg`;
    try {
      const res = await giveBack(id, quelle);
      expect(res).toEqual({
        status: 503,
        body: { fehler: expect.stringContaining("nicht protokollieren"), code: "not_logged" },
      });
    } finally {
      await t.sql`alter table zugriffe_weg rename to zugriffe`;
    }
    expect(inFolder(user)).toBe(0);
    expect(await attempts(id)).toMatchObject([{ ergebnis: "fehler", beendet: true }]);
    expect((await giveBack(id, quelle)).status).toBe(201);
    expect(inFolder(user)).toBe(1);
  });

  it("legt nichts ab, wenn ein anderer Vorgang übernimmt, während der Eintrag dauert", async () => {
    const user = "uebernommen@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(8, "zugriff"));
    await t.sql`create function test_uebernahme() returns trigger language plpgsql
      as 'begin delete from zuruecklegen_sperren; return new; end'`;
    await t.sql`create trigger test_uebernahme before insert on zugriffe
      for each row execute function test_uebernahme()`;
    try {
      expect((await giveBack(id, quelle)).status).toBe(409);
    } finally {
      await t.sql`drop trigger test_uebernahme on zugriffe`;
    }
    expect(inFolder(user)).toBe(0);
  });

  it("legt bei ausgeschaltetem Protokoll ab, ohne etwas einzutragen", async () => {
    await send("/api/zugriffsprotokoll", { an: false, tage: 30 }, "PUT");
    const quelle = await source("aus@example.org");
    expect((await giveBack(await archive(rawEmail(7, "zugriff")), quelle)).status).toBe(201);
    expect(await accesses()).toEqual([]);
  });
});
