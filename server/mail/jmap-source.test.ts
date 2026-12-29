import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import type { JmapFetch } from "./jmap.ts";
import { type MailboxPollingOptions, pollMailbox } from "./polling.ts";
import { jmapServer } from "./test-jmap.ts";

/* Was den Abruf über JMAP stört: Änderungen während des Lesens, einzelne Mails, Abbruch, ein Server, der nicht antwortet */
describe.skipIf(!testDatenbankUrl)("JMAP-Abruf unter Störungen", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const current = { request: jmapServer().abfragen as JmapFetch };
  const noImap = async () => {
    throw new Error("kein IMAP");
  };
  const send = (method: string, path: string, body?: unknown) =>
    t.anfrage(
      path,
      { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined },
      cookie,
    );
  /** Ein Postfach an diesem Server, sein erster Abruf ist schon gelaufen */
  async function connect(s: ReturnType<typeof jmapServer>) {
    current.request = s.abfragen;
    const res = await send("POST", "/api/quellen", {
      name: `JMAP ${crypto.randomUUID()}`,
      art: "jmap",
      host: "mail.example",
      port: 443,
      benutzer: "anna",
      passwort: "geheim",
    });
    const { id } = (await res.json()) as { id: string };
    await t.abrufeAbwarten(id);
    await t.sql`update quellen set jmap_stand = null, letzter_fehler = null where id = ${id}`;
    s.zustand.mitZugang.length = 0;
    s.zustand.aufrufe.length = 0;
    return {
      id,
      fetch: (options: MailboxPollingOptions = {}) =>
        pollMailbox(t, t.schluessel, id, noImap, {
          fetchRequest: (url, init) => current.request(url, init),
          ...options,
        }),
    };
  }
  /** Mails mit eigenen Nummern je Test, damit keine als doppelt zählt */
  const numbers = { next: 1000 };
  const fill = (s: ReturnType<typeof jmapServer>, count: number, prefix = "m") =>
    Array.from({ length: count }, (_, i) => {
      const n = numbers.next++;
      s.anlegen(`${prefix}${i + 1}`, n);
      return `JMAP ${n}`;
    });
  const archived = async (subjects: string[]) =>
    (await t.sql`select betreff from mails where betreff in ${t.sql(subjects)}`).map((m) => m.betreff as string);

  beforeAll(async () => {
    t = await testApp({ openMailbox: noImap, fetchRequest: (url, init) => current.request(url, init) });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it.each([Number.POSITIVE_INFINITY, 30])(
    "lässt nichts aus, wenn während des Lesens Mails verschwinden (Seiten bis %s)",
    async (hoechstens) => {
      const s = jmapServer({ hoechstens });
      const mailbox = await connect(s);
      const subjects = fill(s, 250);
      const removed = { n: 0 };
      // Vor jeder weiteren Seite räumt jemand vorn auf, einmal mehr als eine ganze Seite
      s.zustand.vorher = ({ position }) => {
        if (!position || removed.n >= 140) return;
        const count = removed.n ? 10 : 120;
        for (let i = 0; i < count; i++) s.loeschen(`m${++removed.n}`);
      };
      expect(await mailbox.fetch()).toMatchObject({ fehler: null });
      expect(removed.n).toBeGreaterThanOrEqual(120);
      const left = subjects.slice(removed.n);
      expect((await archived(left)).sort()).toEqual([...left].sort());
    },
  );

  it("lässt nichts aus, wenn jemand geholte Mails wegräumt, während die nächsten kommen", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    const subjects = fill(s, 150);
    s.zustand.vorher = ({ mail }) => {
      if (mail === "m50") for (let i = 1; i <= 20; i++) s.loeschen(`m${i}`);
    };
    await mailbox.fetch();
    await mailbox.fetch();
    const left = subjects.slice(20);
    expect((await archived(left)).length).toBe(left.length);
  });

  it("holt alle Mails, auch wenn der Server kleinere Seiten liefert als erbeten", async () => {
    const s = jmapServer({ hoechstens: 30 });
    const mailbox = await connect(s);
    fill(s, 70);
    expect(await mailbox.fetch()).toMatchObject({ neu: 70, doppelt: 0, fehler: null });
  });

  it("macht nach einer Mail weiter, die der Server nicht herausgibt, zählt sie und holt sie später nach", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 5);
    s.zustand.kaputt.add("m2");
    expect(await mailbox.fetch()).toMatchObject({ neu: 4, fehler: null, refused: 1 });
    const shown = async () =>
      ((await (await send("GET", "/api/quellen")).json()) as { id: string; refusedMails: number }[]).find(
        (q) => q.id === mailbox.id,
      )!.refusedMails;
    expect(await shown()).toBe(1);
    s.zustand.kaputt.clear();
    expect(await mailbox.fetch()).toEqual({ neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await shown()).toBe(0);
    expect(await t.sql`select 1 from quellen_gmail_mails where quelle_id = ${mailbox.id}`).toHaveLength(0);
  });

  it.each([401, 403, 404])("zählt eine Mail, die der Server mit %i ablehnt, und holt die übrigen", async (status) => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 5);
    s.zustand.abgelehnt.set("m5", status);
    for (const neu of [4, 0]) expect(await mailbox.fetch()).toMatchObject({ neu, fehler: null, refused: 1 });
  });

  it("endet mit der Anmeldung als Grund, wenn der Zugang währenddessen erlischt", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 3);
    current.request = async (url, init) =>
      url.includes("/download/") || s.zustand.aufrufe.length > 4
        ? new Response(null, { status: 401 })
        : s.abfragen(url, init);
    expect((await mailbox.fetch()).fehler).toMatch(/Anmeldung/);
    // Die Mails können nichts dafür
    expect(await t.sql`select versuche from quellen_gmail_mails where quelle_id = ${mailbox.id}`).toEqual(
      Array.from({ length: 3 }, () => ({ versuche: 0 })),
    );
  });

  it("vergisst Mails, die nach der Abfrage ihrer Angaben verschwinden, ohne Fehler und ohne sie zu zählen", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    const subjects = fill(s, 40);
    const removed = { done: false };
    s.zustand.vorher = ({ mail }) => {
      if (!mail || removed.done) return;
      removed.done = true;
      for (let i = 1; i <= 30; i++) s.loeschen(`m${i}`);
    };
    expect(await mailbox.fetch()).toEqual({ neu: 10, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await archived(subjects)).toHaveLength(10);
  });

  it("meldet einen Fehler, wenn gar nichts ankommt, und holt danach alles", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 15);
    for (const id of s.zustand.mails.keys()) s.zustand.kaputt.add(id);
    expect((await mailbox.fetch()).fehler).toMatch(/nicht erreichbar/);
    s.zustand.kaputt.clear();
    expect(await mailbox.fetch()).toMatchObject({ neu: 15, fehler: null });
  });

  it("kommt an allen Mails vorbei, wenn der Server die Angaben einer Seite ablehnt", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 3);
    s.zustand.getFehler = true;
    expect(await mailbox.fetch()).toMatchObject({ neu: 3, fehler: null });
  });

  it("macht nach einem Abbruch dort weiter, ohne etwas noch einmal zu laden", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 5);
    const loaded: string[] = [];
    s.zustand.vorher = ({ mail }) => {
      if (mail) loaded.push(mail);
    };
    expect(await mailbox.fetch({ abschnittMs: 0 })).toMatchObject({ neu: 1, unfertig: true, fehler: null });
    expect(await mailbox.fetch()).toMatchObject({ neu: 4, doppelt: 0, fehler: null });
    expect(new Set(loaded).size).toBe(loaded.length);
  });

  it("vergisst, was noch wartet, wenn die Quelle auf einen anderen Ordner zeigt", async () => {
    const s = jmapServer();
    const mailbox = await connect(s);
    fill(s, 2);
    await mailbox.fetch({ abschnittMs: 0 });
    expect((await send("PATCH", `/api/quellen/${mailbox.id}`, { ordner: "Spam" })).status).toBe(200);
    expect(await t.sql`select 1 from quellen_gmail_mails where quelle_id = ${mailbox.id}`).toHaveLength(0);
  });

  it.each(["apiUrl", "downloadUrl"])(
    "schickt die Zugangsdaten nicht an einen fremden Host aus der Sitzung (%s)",
    async (field) => {
      const mailbox = await connect(jmapServer());
      const path = field === "apiUrl" ? "api" : "download/{accountId}/{blobId}/{name}?type={type}";
      const s = jmapServer({ sitzung: { [field]: `https://fremd.example/jmap/${path}` } });
      current.request = s.abfragen;
      fill(s, 1);
      expect((await mailbox.fetch()).fehler).toMatch(/nicht erreichbar/);
      expect(s.zustand.mitZugang.filter((u) => new URL(u).host !== "mail.example")).toEqual([]);
    },
  );

  describe("ohne Antwort", () => {
    const open: { server?: Server } = {};
    afterAll(() => {
      open.server?.closeAllConnections();
      open.server?.close();
      vi.restoreAllMocks();
    });
    it.each(["stumm", "endlos"])("bricht nach der Zeitgrenze ab und hält die übrigen nicht auf (%s)", async (how) => {
      const mailbox = await connect(jmapServer());
      open.server?.closeAllConnections();
      open.server?.close();
      open.server = createServer((_, res) => {
        if (how === "stumm") return;
        res.writeHead(200, { "content-type": "application/json" });
        const timer = setInterval(() => res.write(" "), 50);
        res.on("close", () => clearInterval(timer));
      });
      await new Promise<void>((ok) => open.server!.listen(0, "127.0.0.1", ok));
      const { port } = open.server.address() as AddressInfo;
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const asked: number[] = [];
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        asked.push(ms);
        return timeout(300);
      });
      current.request = (_, init) => fetch(`http://127.0.0.1:${port}/`, init);
      expect((await mailbox.fetch()).fehler).toMatch(/nicht rechtzeitig/);
      expect(asked).toEqual([30_000]);
      vi.restoreAllMocks();
    });
  });
});
