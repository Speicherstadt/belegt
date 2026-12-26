import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { unzipSync } from "fflate";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { weitergeben } from "../weitergabe/weitergabe.ts";
import { workflowsAusfuehren } from "../workflows/ausfuehren.ts";
import { smtpServer } from "./smtp.ts";
import { containedMail, journalReport, reportLines } from "./test-journal-report.ts";
import { UNPARSABLE } from "./test-unreadable-mail.ts";

/*
 * Journalberichte von Exchange über das SMTP-Journal: Das Original bleibt der Bericht, Angaben und Text kommen aus der
 * enthaltenen Mail. Der Bericht nennt Blindkopien, also bekommen Mitarbeiter und Tokens weder ihn noch seinen Text.
 */
describe.skipIf(!testDatenbankUrl)("Journalberichte gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let employee: string;
  let writeToken: string;
  let readToken: string;
  const servers: ReturnType<typeof smtpServer>[] = [];
  let exchange: number;
  let plain: number;

  const BCC = "geheim-bcc@example.net";
  const listen = async (server: ReturnType<typeof smtpServer>) => {
    servers.push(server);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    return (server.server.address() as AddressInfo).port;
  };
  async function send(port: number, raw: Buffer): Promise<string> {
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port,
      ignoreTLS: true,
      auth: { user: "exchange", pass: writeToken },
    });
    const envelope = { from: "exchange@example.org", to: ["journal@belegt.example"] };
    return (await transport.sendMail({ envelope, raw })).response.split(" ").pop()!;
  }
  const withToken = (path: string) => t.anfrage(path, { headers: { authorization: `Bearer ${readToken}` } });
  const report = (subject: string) => journalReport(subject, reportLines(subject), [containedMail(subject)]);
  const get = async (path: string, cookie = owner) => (await t.anfrage(path, {}, cookie)).json();
  const post = (path: string, body: unknown) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      owner,
    );

  beforeAll(async () => {
    t = await testApp({ oeffnenMit: { name: "App", url: "https://app.example/?u={url}" } });
    owner = (await t.registrieren("anna@example.org")).cookie;
    employee = await zugangAnlegen(t, owner, "team@example.org", {
      rolle: "mitarbeiter",
      recht: "bearbeiten",
      sichtbereich: { ohneOrdnung: true },
    });
    writeToken = await tokenAnlegen(t, owner, "schreiben");
    readToken = await tokenAnlegen(t, owner, "lesen");
    exchange = await listen(smtpServer(t, { exchangeReports: true }));
    plain = await listen(smtpServer(t));
  });
  afterAll(async () => {
    for (const s of servers) await new Promise<void>((ok) => s.close(ok));
    await t?.aufraeumen();
  });

  it("zeigt die enthaltene Mail, behält den Bericht Byte für Byte und hält beide Umschläge fest", async () => {
    const raw = report("Angebot Eins");
    const id = await send(exchange, raw);
    expect(await get(`/api/dokumente/${id}/mail`)).toMatchObject({
      von: "anna@example.org",
      an: ["vertrieb@example.org"],
      kopie: ["kollege@example.org"],
      betreff: "Angebot Eins",
      messageId: "<AngebotEins@example.org>",
      text: "Gr\u00fc\u00dfe, das Angebot.",
      anhaenge: [],
      journalbericht: "journalbericht",
    });
    const original = await t.anfrage(`/api/dokumente/${id}/datei`, {}, owner);
    expect(Buffer.from(await original.arrayBuffer())).toEqual(raw);
    const [d] = await t.sql`select sha256, dateiname from dokumente where id = ${id}`;
    expect(d).toEqual({ sha256: createHash("sha256").update(raw).digest("hex"), dateiname: "Angebot Eins.eml" });

    const deliveries = await get(`/api/dokumente/${id}/zustellungen`);
    const byOrigin = Object.fromEntries(deliveries.map((z: { herkunft: string }) => [z.herkunft, z]));
    expect(byOrigin.journalbericht).toMatchObject({ umschlagVon: "anna@example.org" });
    expect(byOrigin.journalbericht.umschlagAn).toEqual([
      BCC,
      "kollege@example.org",
      "v1@example.org",
      "v2@example.org",
      "vertretung@example.org",
    ]);
    expect(byOrigin.umschlag).toMatchObject({ umschlagAn: ["journal@belegt.example"] });
    expect(await t.sql`select * from belegt_integrity_problems(100)`).toEqual([]);

    // Ein SMTP-Retry legt nichts Neues an
    expect(await send(exchange, raw)).toBe(id);
    expect(await get(`/api/dokumente/${id}/zustellungen`)).toHaveLength(2);
  });

  it("nimmt Anhänge der enthaltenen Mail als Dokumente auf und reiht sie in ihre Unterhaltung ein", async () => {
    const first = await send(exchange, report("Anfrage"));
    const answer = Buffer.from(
      [
        "From: b@example.org",
        "To: anna@example.org",
        "Subject: Re: Anfrage",
        "Message-ID: <antwort@example.org>",
        "In-Reply-To: <Anfrage@example.org>",
        "References: <Anfrage@example.org>",
        'Content-Type: multipart/mixed; boundary="innen"',
        "",
        "--innen",
        "Content-Type: text/plain",
        "",
        "Anbei.",
        "--innen",
        'Content-Type: application/pdf; name="angebot.pdf"',
        'Content-Disposition: attachment; filename="angebot.pdf"',
        "",
        "%PDF-1.7 Angebot",
        "--innen--",
        "",
      ].join("\r\n"),
    );
    const lines = ["Sender: b@example.org", "Message-ID: <antwort@example.org>", `Bcc: ${BCC}`];
    const id = await send(exchange, journalReport("Re: Anfrage", lines, [answer]));
    const mail = await get(`/api/dokumente/${id}/mail`);
    expect(mail.anhaenge.map((a: { dateiname: string }) => a.dateiname)).toEqual(["angebot.pdf"]);
    expect(mail.unterhaltung.map((u: { dokumentId: string }) => u.dokumentId).sort()).toEqual([first, id].sort());
  });

  it("nennt nur den Bericht selbst Journalbericht, nicht eine Mail, die in der enthaltenen Mail steckt", async () => {
    const outer = Buffer.from(
      [
        "From: anna@example.org",
        "To: b@example.org",
        "Subject: Weiterleitung",
        "Message-ID: <weiter@example.org>",
        'Content-Type: multipart/mixed; boundary="innen"',
        "",
        "--innen",
        "Content-Type: message/rfc822",
        'Content-Disposition: attachment; filename="alt.eml"',
        "",
        "From: c@example.org\r\nSubject: Alt\r\n\r\nAlter Text",
        "--innen--",
        "",
      ].join("\r\n"),
    );
    const lines = ["Sender: anna@example.org", "Message-ID: <weiter@example.org>", `Bcc: ${BCC}`];
    const id = await send(exchange, journalReport("Weiterleitung", lines, [outer]));
    const mail = await get(`/api/dokumente/${id}/mail`);
    expect(mail.journalbericht).toBe("journalbericht");
    const attached = mail.anhaenge[0].dokumentId;
    expect(await get(`/api/dokumente/${attached}/mail`, employee)).toMatchObject({ ausMail: id, journalbericht: null });
    expect((await t.anfrage(`/api/dokumente/${attached}/datei`, {}, employee)).status).toBe(200);
  });

  it("gibt den Text der enthaltenen Mail nach der Löschung nirgends mehr heraus, den Kopf schon", async () => {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    const mail = Buffer.from(
      "From: anna@example.org\r\nTo: b@example.org\r\nSubject: Loeschfall\r\nMessage-ID: <weg@example.org>\r\n\r\nLoeschgeheim\r\n",
    );
    const lines = ["Sender: anna@example.org", "Message-ID: <weg@example.org>", `Bcc: ${BCC}`];
    const id = await send(exchange, journalReport("Loeschfall", lines, [mail]));
    const readers = [(p: string) => t.anfrage(p, {}, owner), (p: string) => t.anfrage(p, {}, employee), withToken];
    for (const read of readers)
      expect(await (await read("/api/dokumente?suche=Loeschgeheim")).json()).toMatchObject([{ id }]);
    expect((await post(`/api/dokumente/${id}/einordnung`, { art: "frei", entstanden: today })).status).toBe(201);
    expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, owner)).status).toBe(201);

    for (const read of readers) {
      const view = await (await read(`/api/dokumente/${id}/mail`)).json();
      expect(view).toMatchObject({ von: "anna@example.org", betreff: "Loeschfall", text: "" });
      expect((await read(`/api/dokumente/${id}/enthaltene-mail`)).status).toBe(410);
      for (const group of ["", "&gruppe=geloescht"])
        expect(await (await read(`/api/dokumente?suche=Loeschgeheim${group}`)).json()).toEqual([]);
      expect(await (await read("/api/dokumente?suche=Loeschfall&gruppe=geloescht")).text()).not.toContain("geheim");
    }
    const res = await t.anfrage(`/api/export?von=${today}&bis=${today}`, {}, owner);
    const files = Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer()))).map(
      ([name, bytes]) => [name, Buffer.from(bytes).toString("utf8")] as const,
    );
    expect(files.filter(([, text]) => text.includes("Loeschgeheim")).map(([name]) => name)).toEqual([]);
    expect(files.find(([name]) => name === "protokoll.csv")![1]).toMatch(/Loeschfall.*text_sha256[":\s]+[0-9a-f]{64}/);
    // Die Empfänger aus dem Bericht gehören zum Löschnachweis, sichtbar wie vorher nur für den Inhaber und seine Prüfer
    const deliveries = await get(`/api/dokumente/${id}/zustellungen`);
    expect(deliveries).toContainEqual(expect.objectContaining({ herkunft: "journalbericht", umschlagAn: [BCC] }));
    for (const read of readers.slice(1)) expect((await read(`/api/dokumente/${id}/zustellungen`)).status).toBe(403);
  });

  it("verrät Blindkopien weder Mitarbeitern noch Tokens; sie bekommen statt des Berichts die enthaltene Mail", async () => {
    const id = await send(exchange, report("Vertraulich"));
    for (const read of [(p: string) => t.anfrage(p, {}, employee), withToken]) {
      expect((await read(`/api/dokumente/${id}/datei`)).status).toBe(403);
      expect((await read(`/api/dokumente/${id}/zustellungen`)).status).toBe(403);
      const contained = await read(`/api/dokumente/${id}/enthaltene-mail`);
      expect(contained.status).toBe(200);
      expect(Buffer.from(await contained.arrayBuffer())).toEqual(containedMail("Vertraulich"));
      for (const path of ["", "/mail", "/verlauf", "/inhalt"]) {
        const res = await read(`/api/dokumente/${id}${path}`);
        expect(res.status, path).toBe(200);
        expect(await res.text(), path).not.toContain(BCC);
      }
      for (const search of [BCC, "v1@example.org"])
        expect(await (await read(`/api/dokumente?suche=${encodeURIComponent(search)}`)).json()).toEqual([]);
      expect(await (await read("/api/dokumente?suche=Vertraulich")).json()).toHaveLength(1);
    }
    const [row] = await t.sql`
      select m::text as head, x.text from mails m join mail_texts x using (dokument_id) where dokument_id = ${id}`;
    expect(row!.text).toContain("das Angebot");
    expect(`${row!.head} ${row!.text}`).not.toContain(BCC);

    const zip = async (cookie: string) => {
      const res = await t.anfrage(`/api/dokumente/zip?ids=${id}`, {}, cookie);
      return Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer()))).map(
        ([name, bytes]) => `${name}\n${Buffer.from(bytes).toString("latin1")}`,
      );
    };
    expect((await zip(owner)).join()).toContain(BCC);
    const forEmployee = await zip(employee);
    expect(forEmployee).toHaveLength(1);
    expect(forEmployee[0]).toMatch(/^nicht-enthalten\.txt\n.*Journalbericht/);
    expect(forEmployee[0]).not.toContain(BCC);
  });

  it("trägt die enthaltene Mail im Zugriffsprotokoll ein, einen verweigerten Bericht nicht", async () => {
    const id = await send(exchange, report("Protokolliert"));
    await t.sql`update zugriffsprotokoll_einstellungen set an = true`;
    try {
      expect((await t.anfrage(`/api/dokumente/${id}/datei`, {}, employee)).status).toBe(403);
      await (await t.anfrage(`/api/dokumente/zip?ids=${id}`, {}, employee)).arrayBuffer();
      expect([...(await t.sql`select art from zugriffe`)]).toEqual([]);
      expect((await t.anfrage(`/api/dokumente/${id}/enthaltene-mail`, {}, employee)).status).toBe(200);
      expect([...(await t.sql`select art, dokument_id from zugriffe`)]).toEqual([
        { art: "enthaltene_mail", dokument_id: id },
      ]);
    } finally {
      await t.sql`update zugriffsprotokoll_einstellungen set an = false`;
    }
  });

  it("gibt den Bericht nicht per Link an Dritte; eine gewöhnliche Mail schon", async () => {
    const id = await send(exchange, report("Teilen"));
    const refused = await post(`/api/dokumente/${id}/links`, { tage: 1 });
    expect(refused.status).toBe(409);
    expect((await refused.json()).fehler).toMatch(/BCC/);
    const other = await send(exchange, containedMail("Gewöhnlich"));
    expect((await post(`/api/dokumente/${other}/links`, { tage: 1 })).status).toBe(201);
    expect((await t.anfrage(`/api/dokumente/${other}/enthaltene-mail`, {}, owner)).status).toBe(404);
  });

  it("öffnet den Bericht nicht mit einem anderen Programm; eine gewöhnliche Mail schon", async () => {
    const id = await send(exchange, report("Oeffnen"));
    const refused = await post(`/api/dokumente/${id}/freigabe`, {});
    expect(refused.status).toBe(409);
    expect((await refused.json()).fehler).toMatch(/BCC/);
    const other = await send(exchange, containedMail("Oeffnen gewöhnlich"));
    expect((await post(`/api/dokumente/${other}/freigabe`, {})).status).toBe(201);
  });

  it("lässt einen Bericht, der ohne Schalter ins Archiv kam, ganz wie er ist, auch wenn er mit Schalter noch einmal kommt", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const raw = report("Vorher");
      const id = await send(plain, raw);
      const state = async () => ({
        mail: await get(`/api/dokumente/${id}/mail`, employee),
        deliveries: await get(`/api/dokumente/${id}/zustellungen`),
        file: (await t.anfrage(`/api/dokumente/${id}/datei`, {}, employee)).status,
        contained: (await t.anfrage(`/api/dokumente/${id}/enthaltene-mail`, {}, employee)).status,
      });
      const before = await state();
      expect(before).toMatchObject({ mail: { journalbericht: null }, file: 200, contained: 404 });
      warn.mockClear();
      expect(await send(exchange, raw)).toBe(id);
      expect(await state()).toEqual(before);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(id));
    } finally {
      warn.mockRestore();
    }
  });

  it("bleibt bei dem, was ein Bericht bei der ersten Aufnahme war, auch wenn der Schalter später aus ist", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const good = report("Schalter aus");
      const bad = journalReport("Schalter aus, kaputt", [`Bcc: ${BCC}`], [containedMail("Kaputt")]);
      for (const [raw, kind, count] of [
        [good, "journalbericht", 2],
        [bad, "unlesbarer_bericht", 1],
      ] as const) {
        const id = await send(exchange, raw);
        expect(await send(plain, raw)).toBe(id);
        expect((await get(`/api/dokumente/${id}/mail`)).journalbericht).toBe(kind);
        expect(await get(`/api/dokumente/${id}/zustellungen`)).toHaveLength(count);
        expect((await t.anfrage(`/api/dokumente/${id}/datei`, {}, employee)).status).toBe(403);
      }
    } finally {
      warn.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it("archiviert Berichte mit U+0000 in einer Adresse und mit nicht zerlegbarer Mail, mit und ohne Schalter", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [name, make] of UNPARSABLE) {
      const raw = journalReport(name, reportLines(name), [Buffer.from(make())]);
      const id = await send(exchange, raw);
      expect((await get(`/api/dokumente/${id}/mail`)).journalbericht, name).toBe("unlesbarer_bericht");
      expect(await send(plain, journalReport(`${name}, aus`, reportLines(name), [Buffer.from(make())]))).toBeTruthy();
    }
    const lines = [...reportLines("Null"), "Bcc: a\u0000b@example.org"];
    const id = await send(exchange, journalReport("Null", lines, [containedMail("Null")]));
    expect((await get(`/api/dokumente/${id}/mail`)).journalbericht).toBe("unlesbarer_bericht");
    vi.restoreAllMocks();
  });

  it("findet einen Bericht über „An“ mit einer Adresse aus BCC nur für den, der BCC sehen darf", async () => {
    const id = await send(exchange, report("Suche nach BCC"));
    const found = async (query: string, init: RequestInit = {}, cookie?: string) => {
      const res = await t.anfrage(`/api/dokumente?${query}`, init, cookie);
      expect(res.status).toBe(200);
      return ((await res.json()) as { id: string }[]).some((d) => d.id === id);
    };
    const token = { headers: { authorization: `Bearer ${readToken}` } };
    for (const [recipient, hidden] of [
      ["geheim-bcc", true],
      ["vertrieb@example.org", false],
    ] as const)
      for (const query of [`mailTo=${recipient}`, `suche=an:${recipient}`]) {
        expect(await found(query, {}, owner), query).toBe(true);
        expect(await found(query, {}, employee), query).toBe(!hidden);
        expect(await found(query, token), query).toBe(!hidden);
      }
  });

  it("schickt den Bericht nicht über die Workflow-Aktion „senden“ an ein Programm", async () => {
    const workflow = await post("/api/workflows", {
      name: "Weitergeben",
      ausloeser: "eingang",
      bedingungen: { betreffEnthaelt: "Weitergeben" },
      aktionen: [{ art: "senden", url: "https://programm.example/", dateifeld: "datei", felder: [] }],
    });
    expect(workflow.status, await workflow.clone().text()).toBe(201);
    const id = await send(exchange, report("Weitergeben"));
    const other = await send(exchange, containedMail("Weitergeben ohne Bericht"));
    await workflowsAusfuehren(t.db, { ocr: false });
    const fetched: string[] = [];
    const fake = async (_url: unknown, init?: RequestInit) => {
      fetched.push(await ((init!.body as FormData).get("datei") as File).text());
      return new Response("{}", { status: 201 });
    };
    await weitergeben(t, { schluessel: t.schluessel, basisUrl: "https://belegt.example", abfragen: fake as never });
    expect(fetched).toHaveLength(1);
    expect(await get(`/api/dokumente/${id}/weitergaben`)).toMatchObject([{ stand: "entfallen" }]);
    expect(await get(`/api/dokumente/${other}/weitergaben`)).toMatchObject([{ stand: "gesendet" }]);
  });

  it("packt nur mit dem Schalter aus und nie einen Bericht, der in einer Mail steckt", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Von außen: Wer die Kopfzeile fälscht, gibt sich bei einem anderen Mailserver nicht als anna@example.org aus
      const forged = await send(plain, report("Gefälscht"));
      expect(await get(`/api/dokumente/${forged}/mail`)).toMatchObject({
        von: "exchange@example.org",
        messageId: "<bericht@example.org>",
        journalbericht: null,
      });
      expect(
        (await get(`/api/dokumente/${forged}/zustellungen`)).map((z: { umschlagAn: string[] }) => z.umschlagAn),
      ).toEqual([["journal@belegt.example"]]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("SMTP_JOURNALBERICHTE"));
    } finally {
      warn.mockRestore();
    }
    // Über Exchange steckt die gefälschte Mail selbst im echten Bericht; ausgepackt wird nur der äußere
    const lines = ["Sender: angreifer@example.net", "Message-ID: <bericht@example.org>", "Recipient: anna@example.org"];
    const id = await send(exchange, journalReport("Aussen", lines, [report("Innen")], undefined, "aussen"));
    expect(await get(`/api/dokumente/${id}/mail`)).toMatchObject({ von: "exchange@example.org" });
    const deliveries = await get(`/api/dokumente/${id}/zustellungen`);
    expect(deliveries.map((z: { umschlagVon: string }) => z.umschlagVon).sort()).toEqual([
      "angreifer@example.net",
      "exchange@example.org",
    ]);
  });

  it("archiviert einen Bericht, den es nicht lesen kann, ohne seinen Text zu zeigen", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const id = await send(exchange, journalReport("Kaputt", [`Bcc: ${BCC}`], [containedMail("Kaputt")]));
      expect(await get(`/api/dokumente/${id}/mail`)).toMatchObject({
        betreff: "Kaputt",
        text: "",
        anhaenge: [],
        journalbericht: "unlesbarer_bericht",
      });
      expect((await t.anfrage(`/api/dokumente/${id}/datei`, {}, employee)).status).toBe(403);
      expect((await t.anfrage(`/api/dokumente/${id}/enthaltene-mail`, {}, employee)).status).toBe(404);
      expect((await t.anfrage(`/api/dokumente/${id}/datei`, {}, owner)).status).toBe(200);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("Journalbericht"));
    } finally {
      error.mockRestore();
    }
  });
});
