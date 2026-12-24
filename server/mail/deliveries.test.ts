import type { AddressInfo } from "node:net";
import { unzipSync } from "fflate";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { smtpServer } from "./smtp.ts";

/*
 * Zustellungen über das SMTP-Journal: Umschlagabsender und -empfänger (auch BCC) je Zustellung, versiegelt. Wer sie
 * sieht: Inhaber, Steuerberatung und Prüfer, sonst niemand.
 */
describe.skipIf(!testDatenbankUrl)("Zustellungen im SMTP-Journal gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let inhaber: string;
  let token: string;
  let server: ReturnType<typeof smtpServer>;
  let port: number;

  const BCC = "geheim-bcc@example.net";
  const heute = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

  const roh = (betreff: string) =>
    [
      "From: Anna <anna@example.org>",
      "To: kunde@example.com",
      "Cc: Kollege <kollege@example.org>",
      `Subject: ${betreff}`,
      `Message-ID: <${betreff.replace(/\W/g, "")}@example.org>`,
      "",
      "Das Angebot.",
      "",
    ].join("\r\n");

  async function senden(raw: string, to: string[], from = "anna@example.org"): Promise<string> {
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port,
      secure: false,
      ignoreTLS: true,
      auth: { user: "journal", pass: token },
    });
    const { response } = await transport.sendMail({ envelope: { from, to }, raw });
    return response.split(" ").pop()!;
  }

  const zustellungen = (id: string) =>
    t.sql<{ umschlag_von: string; umschlag_an: string[] }[]>`
      select umschlag_von, umschlag_an from mail_zustellungen where dokument_id = ${id} order by zugestellt_am, id`;
  const befunde = () => t.sql`select * from belegt_integrity_problems(100)`;
  const holen = async (pfad: string, cookie: string) => t.anfrage(pfad, {}, cookie);

  beforeAll(async () => {
    t = await testApp();
    inhaber = (await t.registrieren("anna@example.org")).cookie;
    token = await tokenAnlegen(t, inhaber, "schreiben");
    server = smtpServer(t);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    port = (server.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((ok) => server?.close(ok));
    await t?.aufraeumen();
  });

  it("speichert Absender und Empfänger des Umschlags, auch einen, der in keiner Kopfzeile steht", async () => {
    const id = await senden(roh("Angebot"), ["kunde@example.com", "kollege@example.org", BCC]);
    const res = await holen(`/api/dokumente/${id}/zustellungen`, inhaber);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        dokumentId: id,
        umschlagVon: "anna@example.org",
        umschlagAn: [BCC, "kollege@example.org", "kunde@example.com"],
        herkunft: "umschlag",
        zugestelltAm: expect.stringMatching(/^\d{4}-.*Z$/),
      },
    ]);
    const [siegel] = await t.sql`select count(*)::int as n from seals where table_name = 'mail_zustellungen'`;
    expect(siegel!.n).toBe(1);
    expect(await befunde()).toEqual([]);
  });

  it("lässt dieselbe Mail ein Dokument und ergänzt eine Zustellung mit anderem Umschlag", async () => {
    const raw = roh("Zweimal");
    const id = await senden(raw, ["kunde@example.com"]);
    expect(await senden(raw, [BCC])).toBe(id);
    expect(await senden(raw, [BCC], "weiterleitung@example.org")).toBe(id);
    expect(await zustellungen(id)).toEqual([
      { umschlag_von: "anna@example.org", umschlag_an: ["kunde@example.com"] },
      { umschlag_von: "anna@example.org", umschlag_an: [BCC] },
      { umschlag_von: "weiterleitung@example.org", umschlag_an: [BCC] },
    ]);
  });

  it("legt bei einer Wiederholung mit gleichem Absender und gleichen Empfängern nichts Neues an", async () => {
    const raw = roh("Wiederholt");
    const id = await senden(raw, ["kunde@example.com", BCC]);
    expect(await senden(raw, [BCC, "kunde@example.com"])).toBe(id);
    expect(await zustellungen(id)).toHaveLength(1);
  });

  it("bleibt auch gleichzeitig bei einem Dokument und einer Zustellung je Umschlag", async () => {
    const raw = roh("Gleichzeitig");
    const ids = await Promise.all([
      senden(raw, ["kunde@example.com"]),
      senden(raw, ["kunde@example.com"]),
      senden(raw, [BCC]),
      senden(raw, ["kunde@example.com"]),
      senden(raw, [BCC]),
    ]);
    expect(new Set(ids).size).toBe(1);
    expect(await zustellungen(ids[0]!)).toHaveLength(2);
    // Dasselbe für eine Mail, die schon im Archiv liegt
    await Promise.all([1, 2, 3].map(() => senden(raw, ["neu@example.com"])));
    expect(await zustellungen(ids[0]!)).toHaveLength(3);
  });

  it("ergänzt die Zustellung an einer Mail, die schon auf anderem Weg ins Archiv kam", async () => {
    const raw = roh("Importiert");
    const form = new FormData();
    form.append("datei", new File([raw], "importiert.eml"));
    const { neu } = await (await t.anfrage("/api/mails", { method: "POST", body: form }, inhaber)).json();
    expect(await zustellungen(neu[0])).toEqual([]);
    expect(await senden(raw, [BCC])).toBe(neu[0]);
    expect(await zustellungen(neu[0])).toHaveLength(1);
  });

  it("nimmt den leeren Absender einer Unzustellbarkeitsmeldung an (RFC 5321, 4.5.5)", async () => {
    const id = await senden(roh("Unzustellbar"), ["anna@example.org"], "");
    expect(await zustellungen(id)).toEqual([{ umschlag_von: "", umschlag_an: ["anna@example.org"] }]);
  });

  it("quittiert die Mail nicht, wenn sich die Zustellung nicht speichern lässt", async () => {
    const raw = roh("Scheitert");
    const schon = roh("Scheitert später");
    const id = await senden(schon, ["kunde@example.com"]);
    await t.sql.unsafe(`create function test_scheitert() returns trigger language plpgsql as
      'begin raise exception ''Test''; end'`);
    await t.sql`create trigger test_scheitert before insert on mail_zustellungen
      for each row execute function test_scheitert()`;
    try {
      await expect(senden(raw, [BCC])).rejects.toMatchObject({ responseCode: 451 });
      await expect(senden(schon, [BCC])).rejects.toMatchObject({ responseCode: 451 });
    } finally {
      await t.sql`drop trigger test_scheitert on mail_zustellungen`;
      await t.sql`drop function test_scheitert()`;
    }
    expect(await t.sql`select 1 from mails where betreff = 'Scheitert'`).toHaveLength(0);
    expect(await zustellungen(id)).toHaveLength(1);
    // Der Mailserver versucht es später noch einmal
    expect(await zustellungen(await senden(raw, [BCC]))).toHaveLength(1);
  });

  it("lehnt Ändern, Löschen und Leeren in Postgres ab", async () => {
    await expect(t.sql`update mail_zustellungen set umschlag_an = '{}'`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(t.sql`delete from mail_zustellungen`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(t.sql`truncate mail_zustellungen`).rejects.toThrow(/darf nicht geleert werden/);
  });

  it("behält die Zustellung nach der Löschung; dieselbe Mail kommt danach als neues Dokument", async () => {
    const raw = roh("Gelöscht");
    const id = await senden(raw, [BCC]);
    const json = (body: unknown): RequestInit => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await t.anfrage(`/api/dokumente/${id}/einordnung`, json({ art: "frei", entstanden: heute }), inhaber);
    expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, inhaber)).status).toBe(201);
    expect(await zustellungen(id)).toHaveLength(1);
    // Eine Aufnahme, die gleichzeitig läuft, hängt nichts mehr an das gelöschte Dokument
    await expect(
      t.sql`insert into mail_zustellungen (dokument_id, umschlag_von, umschlag_an) values (${id}, '', '{a@example.org}')`,
    ).rejects.toThrow(/ist gelöscht/);
    const neu = await senden(raw, [BCC]);
    expect(neu).not.toBe(id);
    expect(await zustellungen(neu)).toHaveLength(1);
    expect(await befunde()).toEqual([]);
  });

  describe("Sichtbarkeit", () => {
    let id: string;
    let alle: Record<"steuerberatung" | "pruefer" | "fremderPruefer" | "lesen" | "bearbeiten", string>;

    beforeAll(async () => {
      id = await senden(roh("Vertraulich"), ["kunde@example.com", BCC]);
      const mitarbeiter = (recht: "lesen" | "bearbeiten") =>
        zugangAnlegen(t, inhaber, `${recht}@example.org`, {
          rolle: "mitarbeiter",
          recht,
          sichtbereich: { ohneOrdnung: true },
        });
      const pruefer = (email: string, von: string, bis: string) =>
        zugangAnlegen(t, inhaber, email, { rolle: "pruefer", zeitraum: { von, bis } });
      alle = {
        steuerberatung: await zugangAnlegen(t, inhaber, "kanzlei@example.org", { rolle: "steuerberatung" }),
        pruefer: await pruefer("pruefer@example.org", heute, heute),
        fremderPruefer: await pruefer("fremd@example.org", "2019-01-01", "2019-12-31"),
        lesen: await mitarbeiter("lesen"),
        bearbeiten: await mitarbeiter("bearbeiten"),
      };
    });

    it("zeigt den Umschlag Inhaber, Steuerberatung und Prüfer im Zeitraum, Mitarbeitern nicht", async () => {
      const pfad = `/api/dokumente/${id}/zustellungen`;
      for (const cookie of [inhaber, alle.steuerberatung, alle.pruefer]) {
        const res = await holen(pfad, cookie);
        expect(res.status).toBe(200);
        expect((await res.json())[0].umschlagAn).toContain(BCC);
      }
      expect((await holen(pfad, alle.fremderPruefer)).status).toBe(404);
      expect((await holen(pfad, alle.lesen)).status).toBe(403);
      expect((await holen(pfad, alle.bearbeiten)).status).toBe(403);
    });

    it("verrät den Umschlag auf keinem anderen Weg, den ein Mitarbeiter oder ein Token hat; Cc sehen alle", async () => {
      const bearer = await tokenAnlegen(t, inhaber, "lesen");
      const mitToken = (pfad: string, init: RequestInit = {}) =>
        t.anfrage(pfad, { ...init, headers: { authorization: `Bearer ${bearer}`, ...init.headers } });
      expect((await mitToken(`/api/dokumente/${id}/zustellungen`)).status).toBe(403);
      const schreibend = await t.anfrage(`/api/dokumente/${id}/zustellungen`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(schreibend.status).toBe(403);

      const lesen = [(pfad: string) => holen(pfad, alle.lesen), (pfad: string) => mitToken(pfad)];
      for (const abfrage of lesen) {
        const mail = await abfrage(`/api/dokumente/${id}/mail`);
        expect(mail.status).toBe(200);
        expect((await mail.json()).kopie).toEqual(["kollege@example.org"]);
        for (const pfad of ["", "/mail", "/verlauf", "/inhalt", "/datei"]) {
          const res = await abfrage(`/api/dokumente/${id}${pfad}`);
          expect(res.status, pfad).toBe(200);
          expect(await res.text(), pfad).not.toContain(BCC);
        }
        const treffer = await abfrage(`/api/dokumente?suche=${encodeURIComponent(BCC)}`);
        expect(await treffer.json()).toEqual([]);
      }
      for (const pfad of ["nachweis", "nachweis.pdf"])
        expect(await (await holen(`/api/dokumente/${id}/${pfad}`, alle.lesen)).text()).not.toContain(BCC);
      expect((await holen(`/api/export?von=${heute}&bis=${heute}`, alle.lesen)).status).toBe(403);
      const zip = await holen(`/api/dokumente/zip?ids=${id}`, alle.lesen);
      const dateien = Object.values(unzipSync(new Uint8Array(await zip.arrayBuffer())));
      expect(dateien.map((d) => new TextDecoder().decode(d)).join()).not.toContain(BCC);

      const mcp = await mitToken("/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "dokument_lesen", arguments: { id } },
        }),
      });
      const antwort = await mcp.text();
      expect(antwort).toContain("kollege@example.org");
      expect(antwort).not.toContain(BCC);
    });
  });
});
