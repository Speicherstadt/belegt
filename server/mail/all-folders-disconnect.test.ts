import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { type OpenImapMailbox, pollMailbox } from "./polling.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

/* Postfach mit allen Ordnern: Was nach einem Abriss der Verbindung aus den übrigen Ordnern wird */
describe.skipIf(!testDatenbankUrl)("Alle Ordner nach einem Verbindungsabbruch", () => {
  const p = createTestMailboxes();
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp({ openMailbox: p.openMailbox });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  /** Posteingang, Projekte und Sent mit je einer Mail */
  async function source(name: string) {
    const user = `${name}@example.org`;
    for (const folder of ["Projekte", "Sent"]) p.getAccount(user).folders.set(folder, p.createFolder());
    const res = await t.anfrage(
      "/api/quellen",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: user, host: "imap.example.org", benutzer: user, passwort: "geheim-123" }),
      },
      cookie,
    );
    const { id } = (await res.json()) as { id: string };
    await t.abrufeAbwarten(id);
    await t.sql`update quellen set alle_ordner = true where id = ${id}`;
    p.deliver(user, rawEmail(1, name));
    p.deliver(user, rawEmail(2, name), "Projekte");
    p.deliver(user, rawEmail(3, name), "Sent");
    return id;
  }
  const lost = () => Object.assign(new Error("Connection not available"), { code: "NoConnection" });

  /** Der Posteingang beendet jedes Mal die Verbindung; danach geht mit ihr nichts mehr. reachable: ab dann wieder erreichbar */
  function breaking(reachable = true) {
    const count = { opened: 0, closed: 0 };
    const open: OpenImapMailbox = async (access) => {
      if (count.opened && !reachable) throw Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
      count.opened++;
      const mailbox = await p.openMailbox(access);
      const state = { lost: false };
      const alive = () => {
        if (state.lost) throw lost();
      };
      return {
        ...mailbox,
        alleOrdner: {
          auflisten: async () => {
            alive();
            return mailbox.alleOrdner!.auflisten();
          },
          oeffnen: async (folder) => {
            alive();
            if (folder === "INBOX") state.lost = true;
            alive();
            return mailbox.alleOrdner!.oeffnen(folder);
          },
        },
        close: async () => {
          count.closed++;
        },
      };
    };
    return { open, count };
  }
  const subjects = async (name: string) =>
    (await t.sql`select betreff from mails where betreff like ${`${name}%`} order by betreff`).map((m) => m.betreff);
  const errors = async (id: string) =>
    Object.fromEntries(
      (await t.sql`select ordner, fehler from quellen_ordner where quelle_id = ${id}`).map((o) => [o.ordner, o.fehler]),
    );

  it("holt die übrigen Ordner über eine neue Verbindung und schließt jede", async () => {
    const id = await source("neu");
    const { open, count } = breaking();
    const result = await pollMailbox(t, t.schluessel, id, open);
    expect(result.fehler).toMatch(/^1 von 3 Ordnern nicht abgerufen/);
    expect(await subjects("neu")).toHaveLength(2);
    expect(await errors(id)).toMatchObject({ INBOX: "Der Server ist nicht erreichbar", Projekte: null, Sent: null });
    expect(count).toEqual({ opened: 2, closed: 2 });
  });

  it("vermerkt den Fehler an allen übrigen, wenn keine neue Verbindung zustande kommt", async () => {
    const id = await source("weg");
    const result = await pollMailbox(t, t.schluessel, id, breaking(false).open);
    expect(result.fehler).toMatch(/^3 von 3 Ordnern nicht abgerufen/);
    const text = expect.stringMatching(/^Nicht abgerufen/);
    expect(await errors(id)).toMatchObject({ INBOX: "Der Server ist nicht erreichbar", Projekte: text, Sent: text });
    // Beim nächsten Abruf ist er wieder da
    expect((await pollMailbox(t, t.schluessel, id, p.openMailbox)).fehler).toBeNull();
    expect(await subjects("weg")).toHaveLength(3);
  });

  it("hört nach zwei Abbrüchen in Folge auf, und jeder Ordner kommt reihum dran", async () => {
    const id = await source("stumm");
    const user = "stumm@example.org";
    for (const folder of ["A", "B", "C", "D"]) p.getAccount(user).folders.set(folder, p.createFolder());
    const tried: string[] = [];
    const broken = new Set(["INBOX", "Projekte", "Sent", "A", "B", "C", "D"]);
    const open: OpenImapMailbox = async (access) => {
      const mailbox = await p.openMailbox(access);
      const oeffnen = async (folder: string) => {
        tried.push(folder);
        if (broken.has(folder)) throw lost();
        return mailbox.alleOrdner!.oeffnen(folder);
      };
      return { ...mailbox, alleOrdner: { ...mailbox.alleOrdner!, oeffnen } };
    };
    const run = async () => {
      tried.length = 0;
      const { fehler } = await pollMailbox(t, t.schluessel, id, open);
      return { tried: [...tried], fehler };
    };
    const rounds = [await run(), await run(), await run(), await run()];
    for (const r of rounds) {
      expect(r.tried).toHaveLength(2);
      expect(r.fehler).toMatch(/^7 von 7 Ordnern nicht abgerufen\. Der Server ist nicht erreichbar/);
    }
    expect(new Set(rounds.flatMap((r) => r.tried))).toEqual(broken);
    // Danach beginnt die nächste Runde, wieder mit allen
    const next = new Set<string>();
    for (let i = 0; i < 6; i++) for (const folder of (await run()).tried) next.add(folder);
    expect(next).toEqual(broken);
    // Heile Ordner kommen vor denen mit Fehler und zählen nicht als Abbruch
    for (const folder of ["Projekte", "Sent", "D"]) broken.delete(folder);
    for (let i = 0; i < 4; i++) await run();
    expect(await subjects("stumm")).toHaveLength(2);
    expect((await run()).tried.slice(0, 3).sort()).toEqual(["D", "Projekte", "Sent"]);
    expect(await errors(id)).toMatchObject({ Projekte: null, Sent: null, D: null });
    broken.clear();
    expect((await run()).fehler).toBeNull();
    expect(await errors(id)).toMatchObject({ INBOX: null, A: null, B: null, C: null });
  });
});
