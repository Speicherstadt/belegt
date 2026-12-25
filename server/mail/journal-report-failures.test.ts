import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import PostalMime from "postal-mime";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { smtpServer } from "./smtp.ts";
import { containedMail, journalReport, reportLines } from "./test-journal-report.ts";

/* Journalberichte, bei denen Speicher oder Datenbank nicht alles annehmen: Was sie sind, darf dabei nie verloren gehen */
describe.skipIf(!testDatenbankUrl)("Journalberichte bei Fehlern gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let employee: string;
  let token: string;
  let server: ReturnType<typeof smtpServer>;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    employee = await zugangAnlegen(t, owner, "team@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: { ohneOrdnung: true },
    });
    token = await tokenAnlegen(t, owner, "schreiben");
    server = smtpServer(t, { exchangeReports: true });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  });
  afterAll(async () => {
    if (server) await new Promise<void>((ok) => server.close(ok));
    await t?.aufraeumen();
  });
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const send = async (raw: Buffer) =>
    (
      await nodemailer
        .createTransport({
          host: "127.0.0.1",
          port: (server.server.address() as AddressInfo).port,
          ignoreTLS: true,
          auth: { user: "exchange", pass: token },
        })
        .sendMail({ envelope: { from: "exchange@example.org", to: ["journal@belegt.example"] }, raw })
    ).response
      .split(" ")
      .pop()!;
  const get = async (path: string, cookie = owner) => (await t.anfrage(path, {}, cookie)).json();
  const count = async () => (await t.sql`select count(*)::int as n from dokumente`)[0]!.n as number;

  /** Was das Archiv zu einem Bericht sagt; ein Mitarbeiter bekommt ihn in keinem Fall */
  async function stateOf(id: string) {
    expect((await t.anfrage(`/api/dokumente/${id}/datei`, {}, employee)).status).toBe(403);
    expect(JSON.stringify(await get(`/api/dokumente/${id}/mail`, employee))).not.toContain("geheim-bcc");
    const origins = (await get(`/api/dokumente/${id}/zustellungen`)).map((z: { herkunft: string }) => z.herkunft);
    return { mail: await get(`/api/dokumente/${id}/mail`), origins: origins.sort() };
  }

  /** Lässt Postgres Zeilen in einer Tabelle ablehnen, solange run läuft */
  async function rejecting(table: "mails" | "inhalte", condition: string, run: () => Promise<void>) {
    await t.sql.unsafe(`create function ablehnen() returns trigger language plpgsql as
      $$ begin raise exception 'Wert' using errcode = '54000'; end $$;
      create trigger ablehnen before insert on ${table} for each row when (${condition}) execute function ablehnen()`);
    try {
      await run();
    } finally {
      await t.sql.unsafe(`drop trigger ablehnen on ${table}; drop function ablehnen()`);
    }
  }

  it.each([
    ["dem Bericht", 0],
    ["der enthaltenen Mail", 1],
    ["den Angaben der enthaltenen Mail", 2],
  ])("antwortet mit 451 und speichert nichts, wenn bei %s der Arbeitsspeicher fehlt", async (name, before) => {
    const raw = journalReport(name, reportLines(name), [containedMail(name)]);
    const documents = await count();
    const { parse } = PostalMime;
    const spy = vi.spyOn(PostalMime, "parse");
    for (const _ of Array.from({ length: before }))
      spy.mockImplementationOnce((...args) => parse.apply(PostalMime, args));
    spy.mockRejectedValueOnce(new RangeError("Array buffer allocation failed"));
    await expect(send(raw)).rejects.toMatchObject({ responseCode: 451 });
    expect(spy).toHaveBeenCalledTimes(before + 1);
    expect(await count()).toBe(documents);
    // Beim nächsten Versuch kommt der Bericht ganz an
    expect((await stateOf(await send(raw))).mail.journalbericht).toBe("journalbericht");
  });

  it("bleibt ein Bericht mit beiden Zustellungen, wenn die Datenbank seinen Text oder alle Angaben ablehnt", async () => {
    const both = ["journalbericht", "umschlag"];
    await rejecting("inhalte", "new.text <> ''", async () => {
      const id = await send(journalReport("Ohne Text", reportLines("Ohne Text"), [containedMail("Ohne Text")]));
      expect(await stateOf(id)).toMatchObject({
        mail: { journalbericht: "journalbericht", von: "anna@example.org", betreff: "Ohne Text", text: "" },
        origins: both,
      });
    });
    await rejecting("mails", "new.betreff <> ''", async () => {
      const id = await send(journalReport("Ohne alles", reportLines("Ohne alles"), [containedMail("Ohne alles")]));
      expect(await stateOf(id)).toMatchObject({
        mail: { journalbericht: "journalbericht", von: null, betreff: "", text: "" },
        origins: both,
      });
      const unreadable = await send(journalReport("Unlesbar", ["To: b@example.org"], [containedMail("Unlesbar")]));
      expect(await stateOf(unreadable)).toMatchObject({
        mail: { journalbericht: "unlesbarer_bericht", betreff: "", text: "" },
        origins: ["unlesbarer_bericht"],
      });
    });
    expect(await t.sql`select * from belegt_integrity_problems(100)`).toEqual([]);
  });
});
