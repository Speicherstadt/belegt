import type { AddressInfo } from "node:net";
import { unzipSync } from "fflate";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import { extractPendingContent, removeBccFromTexts } from "../content/content.ts";
import { textFor } from "../matching/attributes.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { weitergeben } from "../weitergabe/weitergabe.ts";
import { smtpServer } from "./smtp.ts";
import { containedMail, journalReport, reportLines } from "./test-journal-report.ts";
import { UNPARSABLE } from "./test-unreadable-mail.ts";

/* Blindkopien im Original einer Mail bekommt nur, wer sie sehen darf (server/mail/original-access.ts, docs/mitarbeiter-mails.md) */
describe.skipIf(!testDatenbankUrl)("Mails mit Bcc im Original gegen Postgres", { timeout: 60_000 }, () => {
  const BCC = "blind@example.net";
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let advisor: string;
  let auditor: string;
  /** Absender, Empfänger und ein Mitarbeiter ohne Mailadresse, der alles sieht */
  let sender: string;
  let recipient: string;
  let everything: string;
  let token: string;
  let writeToken: string;

  const post = (path: string, body: unknown, cookie = owner) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const withToken = (path: string) => t.anfrage(path, { headers: { authorization: `Bearer ${token}` } });
  const status = async (id: string, cookie: string) =>
    (await t.anfrage(`/api/dokumente/${id}/datei`, {}, cookie)).status;
  const unzip = async (res: Response) => unzipSync(new Uint8Array(await res.arrayBuffer()));
  const zip = (ids: string[], cookie: string) => t.anfrage(`/api/dokumente/zip?ids=${ids.join(",")}`, {}, cookie);

  const head = (subject: string, extra: string[] = []) => [
    "From: Mia <Mia@example.org>",
    "To: tom@example.org",
    `Subject: ${subject}`,
    ...extra,
  ];
  const eml = (subject: string, extra: string[] = [], body = "Text") =>
    [...head(subject, extra), "", body, ""].join("\r\n");
  async function add(raw: string | Uint8Array): Promise<string> {
    const form = new FormData();
    form.append("datei", new File([raw as BlobPart], "mail.eml"));
    const { neu } = await (await t.anfrage("/api/mails", { method: "POST", body: form }, owner)).json();
    return neu[0];
  }
  async function upload(raw: string, name: string): Promise<string> {
    const form = new FormData();
    form.append("datei", new File([raw], name));
    return (await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, owner)).json()).id;
  }

  beforeAll(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    t = await testApp({ openWith: { name: "App", url: "https://app.example/?u={url}" } });
    owner = (await t.registrieren("anna@example.org")).cookie;
    const employee = (email: string, sichtbereich: Partial<Scope>) =>
      zugangAnlegen(t, owner, email, { rolle: "mitarbeiter", recht: "lesen", sichtbereich });
    sender = await employee("mia@example.org", { mailadressen: ["mia@example.org"], nurEigeneMails: true });
    recipient = await employee("tom@example.org", { mailadressen: ["tom@example.org"], nurEigeneMails: true });
    everything = await employee("alles@example.org", {});
    advisor = await zugangAnlegen(t, owner, "stb@example.org", { rolle: "steuerberatung" });
    auditor = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2000-01-01", bis: "2099-12-31" },
    });
    token = await tokenAnlegen(t, owner, "lesen");
    writeToken = await tokenAnlegen(t, owner, "schreiben");
  }, 120_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await t?.aufraeumen();
  });

  it.each([
    ["Bcc", [`Bcc: ${BCC}`]],
    ["kleingeschrieben", [`bcc: ${BCC}`]],
    ["mit Leerzeichen vor dem Doppelpunkt", [`BCC : ${BCC}`]],
    ["gefaltet", ["Bcc:", ` ${BCC}`]],
    ["hinter einem einzelnen Wagenrücklauf", [`X-Test: 1\rBcc: ${BCC}`]],
    ["nach einer leeren", ["Bcc:", `Bcc: ${BCC}`]],
  ])("gibt das Original nur Absender, Inhaber, Steuerberatung und Prüfer: %s", async (name, extra) => {
    const id = await add(eml(name, extra));
    for (const allowed of [owner, advisor, auditor, sender]) expect(await status(id, allowed)).toBe(200);
    for (const denied of [recipient, everything]) {
      const res = await t.anfrage(`/api/dokumente/${id}/datei`, {}, denied);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "bcc", fehler: expect.stringMatching(/Blindkopien/) });
      // Die Mail selbst sieht er weiter
      const view = await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, denied)).text();
      expect(view).toContain(name);
      expect(view).not.toContain(BCC);
    }
    expect((await withToken(`/api/dokumente/${id}/datei`)).status).toBe(403);
  });

  it("lässt Mails ohne Bcc, mit leerer Zeile und mit Bcc nur im Text wie bisher", async () => {
    for (const raw of [
      eml("ohne"),
      eml("leer", ["Bcc:", "X-Test: 1"]),
      eml("leer gefaltet", ["Bcc: ", " "]),
      eml("im Text", [], `Bcc: ${BCC}`),
      `From mia@example.org Thu Dec 24 10:00:00 2026\r\n${eml("mbox")}`,
    ]) {
      const id = await add(raw);
      for (const cookie of [recipient, everything]) expect(await status(id, cookie), raw.slice(0, 80)).toBe(200);
      expect((await withToken(`/api/dokumente/${id}/datei`)).status).toBe(200);
    }
  });

  it("nimmt den Absender nur als Ausnahme, wenn er eindeutig ist; bei Resent-Bcc zählt, wer weitergeschickt hat", async () => {
    const two = await add(["From: tom@example.org", ...head("zwei Absender", [`Bcc: ${BCC}`]), "", "x"].join("\r\n"));
    expect(await status(two, recipient)).toBe(403);
    const resent = (from: string) =>
      add(eml(`weiter ${from}`, [`Resent-From: ${from}`, "Resent-To: x@example.org", `Resent-Bcc: ${BCC}`]));
    const byTom = await resent("tom@example.org");
    expect(await status(byTom, recipient)).toBe(200);
    expect(await status(byTom, sender)).toBe(403);
    expect(await status(await resent("mia@example.org"), recipient)).toBe(403);
  });

  it("gibt eine Mail nicht heraus, deren Kopf oder Aufbau sich nicht sicher lesen lässt", async () => {
    const odd = await add(eml("seltsam", ["Zeile ohne Feld"]));
    const [, deep] = UNPARSABLE[0]!;
    for (const id of [odd, await add(deep())]) {
      expect(await status(id, everything)).toBe(403);
      expect(await status(id, owner)).toBe(200);
    }
  });

  describe("weitergeleitet als Anhang", () => {
    const inner = eml("Innen", [`Bcc: ${BCC}`]);
    const outer = (subject: string, part: string[], content = inner) =>
      [
        "From: chef@example.org",
        "To: tom@example.org",
        `Subject: ${subject}`,
        'Content-Type: multipart/mixed; boundary="g"',
        "",
        "--g",
        "",
        "Siehe Anhang",
        "--g",
        ...part,
        "",
        content,
        "--g--",
        "",
      ].join("\r\n");
    const attached = ["Content-Type: message/rfc822", 'Content-Disposition: attachment; filename="innen.eml"'];

    it("sperrt den Anhang und die äußere Mail", async () => {
      for (const [name, part, content] of [
        ["Anhang", attached, inner],
        [
          "als Datei",
          [
            'Content-Type: application/octet-stream; name="innen.eml"',
            "Content-Disposition: attachment",
            "Content-Transfer-Encoding: base64",
          ],
          Buffer.from(`${inner}2`).toString("base64"),
        ],
        ["im Text", ["Content-Type: message/rfc822"], inner],
      ] as const) {
        const id = await add(outer(name, [...part], content));
        expect(await status(id, recipient), name).toBe(403);
        expect(await status(id, owner), name).toBe(200);
        const { anhaenge } = await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();
        expect(anhaenge, name).toHaveLength(name === "im Text" ? 0 : 1);
        for (const a of anhaenge) expect(await status(a.dokumentId, recipient), name).toBe(403);
      }
    });

    it("zeigt die Adresse auch nicht im Text der äußeren Mail, neu wie älter", async () => {
      const long = Array.from({ length: 6 }, (_, i) => `blind-nummer-${i}@example.net`).join(", ");
      const id = await add(outer("Text", ["Content-Type: message/rfc822"], eml("Innen", [`Bcc: ${long}`])));
      const text = async (cookie: string) =>
        (await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, cookie)).json()).text as string;
      for (const cookie of [recipient, owner]) {
        expect(await text(cookie)).toMatch(/To: +tom@example\.org[\s\S]*Text$/);
        expect(await text(cookie)).not.toMatch(/bcc|blind/i);
      }
      const old =
        "Hallo\n\n--------------------\nFrom: a@x.de\nBcc:  b@x.de,\n      c@x.de\n--------------------\n\nInnen";
      await t.sql`alter table mails disable trigger user`;
      await t.sql`update mails set text = ${old}, text_sha256 = null where dokument_id = ${id}`;
      await t.sql`alter table mails enable trigger user`;
      const cleaned = "Hallo\n\n--------------------\nFrom: a@x.de\n--------------------\n\nInnen";
      for (const cookie of [recipient, owner]) expect(await text(cookie)).toBe(cleaned);
    });

    it("nimmt sie aus dem älteren Text einer Mail auf jedem Weg: MCP, Suche, Ausschnitt, Vorschläge", async () => {
      const id = await add(eml("Bestand"));
      const old = `Hallo\n\n--------------------\nFrom: a@x.de\nBcc: ${BCC},\n     zweite@bestand.example\n--------------------\n\nInnen`;
      await t.sql`alter table mails disable trigger user`;
      await t.sql`update mails set text = ${old}, text_sha256 = null where dokument_id = ${id}`;
      await t.sql`alter table mails enable trigger user`;
      await t.sql`select belegt_suchtext(${id})`;
      const res = await t.anfrage("/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "dokument_text", arguments: { id } },
        }),
      });
      const search = async (word: string) => (await t.anfrage(`/api/dokumente?suche=${word}`, {}, everything)).text();
      const outputs = {
        mcp: await res.text(),
        search: await search("Innen"),
        matching: await textFor(t.db, id),
      };
      for (const [way, output] of Object.entries(outputs)) {
        expect(output, way).toContain("Innen");
        expect(output, way).not.toMatch(/blind|bestand\.example/);
      }
      expect(await search("zweite@bestand.example")).toBe("[]");
    });

    it.each([
      ["mit Leerzeile vorn", "\r\n"],
      ["mit maskierter Trennzeile vorn", ">From mia Thu\r\n"],
      ["mit einer Zeile, die kein Feld ist", "Hinweis\r\n"],
    ])("sperrt eine hochgeladene .eml und nimmt die Adresse aus der Suche: %s", async (name, before) => {
      const address = `a${name.length}@vorn.example`;
      const raw = `${before}${eml(name, [`Bcc: ${address}`])}`;
      const id = await upload(raw, `${name}.eml`);
      const found = async () =>
        (await (await t.anfrage(`/api/dokumente?suche=${address}`, {}, everything)).text()).includes(id);
      while ((await extractPendingContent(t)).processed);
      expect(await status(id, everything)).toBe(403);
      expect(await found()).toBe(false);
      await t.sql`update inhalte set text = ${raw} where dokument_id = ${id}`;
      expect(await found()).toBe(true);
      expect(await removeBccFromTexts(t.db)).toBe(1);
      expect(await found()).toBe(false);
    });

    it("nennt sie auf keinem Weg, den ein Mitarbeiter zu einer Mail und ihrem Anhang hat", async () => {
      const id = await add(`Bcc: ${BCC}\r\n${outer("Wege", attached, eml("Wege innen", [`Bcc: ${BCC}`]))}`);
      const { anhaenge } = await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();
      while ((await extractPendingContent(t)).processed);
      const paths = ["", "/datei", "/mail", "/inhalt", "/verlauf", "/nachweis", "/ansicht", "/notizen", "/vorschlag"];
      for (const doc of [id, anhaenge[0].dokumentId])
        for (const path of [...paths, "/archivfassung", "/aehnliche", "/vorschaubild", "/ableitungen"]) {
          const body = await (await t.anfrage(`/api/dokumente/${doc}${path}`, {}, recipient)).text();
          expect(body, path).not.toContain(BCC);
        }
      const hits = await (await t.anfrage(`/api/dokumente?suche=${BCC}`, {}, recipient)).json();
      const ids = hits.map((d: { id: string }) => d.id);
      expect([ids.includes(id), ids.includes(anhaenge[0].dokumentId)]).toEqual([false, false]);
    });

    it("findet die Adresse nicht über den Text einer Mail, die als Datei im Archiv liegt, auch aus älterem Bestand", async () => {
      const raw = eml("Hochgeladen", [`Bcc: ${BCC},`, " zweite@geheim.example"], "Rechnungstext");
      const id = await upload(raw, "gesendet.eml");
      const found = async (word: string, cookie: string) =>
        ((await (await t.anfrage(`/api/dokumente?suche=${word}`, {}, cookie)).json()) as { id: string }[]).some(
          (d) => d.id === id,
        );
      const check = async () => {
        expect(await found("Rechnungstext", everything)).toBe(true);
        expect(await found("zweite@geheim.example", everything)).toBe(false);
        const [row] = await t.sql`select text from inhalte where dokument_id = ${id}`;
        expect(row!.text).not.toMatch(/geheim|blind/);
        expect(row!.text).toContain("Subject: Hochgeladen");
      };
      while ((await extractPendingContent(t)).processed);
      await check();
      // Vor dieser Regel gelesen
      await t.sql`update inhalte set text = ${raw} where dokument_id = ${id}`;
      expect(await found("zweite@geheim.example", everything)).toBe(true);
      expect(await removeBccFromTexts(t.db)).toBe(1);
      await check();
      expect(await removeBccFromTexts(t.db)).toBe(0);
      expect(await status(id, everything)).toBe(403);
    });

    it("lässt eine gewöhnliche Textdatei in Ruhe", async () => {
      const id = await upload(`Notizen\nBcc: ${BCC}\n`, "notiz.txt");
      while ((await extractPendingContent(t)).processed);
      const [row] = await t.sql`select text from inhalte where dokument_id = ${id}`;
      expect(row!.text).toContain(BCC);
      expect(await status(id, everything)).toBe(200);
    });
  });

  it("nennt sie im ZIP als nicht enthalten, dem Absender und dem Inhaber gibt es sie", async () => {
    const locked = await add(eml("ZIP mit", [`Bcc: ${BCC}`]));
    const open = await add(eml("ZIP ohne"));
    const files = await unzip(await zip([locked, open], recipient));
    expect(Object.keys(files)).toEqual([expect.stringMatching(/ZIP ohne/), "nicht-enthalten.txt"]);
    expect(new TextDecoder().decode(files["nicht-enthalten.txt"])).toMatch(/ZIP mit\.eml: .*Blindkopien/);
    for (const cookie of [owner, sender, auditor]) {
      const all = Object.keys(await unzip(await zip([locked, open], cookie)));
      expect(all).toHaveLength(2);
      expect(all).not.toContain("nicht-enthalten.txt");
    }
  });

  it("gibt einem API-Token im ZIP weder eine Mail mit Bcc noch einen Journalbericht", async () => {
    const server = smtpServer(t, { exchangeReports: true });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.server.address() as AddressInfo;
    const { response } = await nodemailer
      .createTransport({ host: "127.0.0.1", port, ignoreTLS: true, auth: { user: "exchange", pass: writeToken } })
      .sendMail({
        envelope: { from: "exchange@example.org", to: ["journal@example.org"] },
        raw: journalReport("Bericht", reportLines("Bericht"), [containedMail("Bericht")]),
      });
    await new Promise<void>((ok) => server.close(ok));
    const report = response.split(" ").pop()!;
    const mail = await add(eml("Token", [`Bcc: ${BCC}`]));
    const files = await unzip(await withToken(`/api/dokumente/zip?ids=${report},${mail}`));
    expect(Object.keys(files)).toEqual(["nicht-enthalten.txt"]);
  });

  it("gibt auch die enthaltene Mail eines Journalberichts nicht heraus, wenn sie Bcc nennt", async () => {
    const server = smtpServer(t, { exchangeReports: true });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.server.address() as AddressInfo;
    const send = async (subject: string, contained: Buffer) =>
      (
        await nodemailer
          .createTransport({ host: "127.0.0.1", port, ignoreTLS: true, auth: { user: "exchange", pass: writeToken } })
          .sendMail({
            envelope: { from: "exchange@example.org", to: ["journal@example.org"] },
            raw: journalReport(subject, reportLines(subject), [contained]),
          })
      ).response
        .split(" ")
        .pop()!;
    const id = await send("Mit Bcc", Buffer.concat([Buffer.from(`Bcc: ${BCC}\r\n`), containedMail("Mit Bcc")]));
    const other = await send("Ohne Bcc", containedMail("Ohne Bcc"));
    await new Promise<void>((ok) => server.close(ok));
    const contained = async (mail: string, cookie: string) =>
      (await t.anfrage(`/api/dokumente/${mail}/enthaltene-mail`, {}, cookie)).status;
    await t.sql`update zugriffsprotokoll_einstellungen set an = true`;
    expect([await contained(id, everything), await contained(id, owner)]).toEqual([403, 200]);
    // Nur die herausgegebene steht im Zugriffsprotokoll
    expect([...(await t.sql`select u.email, z.art from zugriffe z join "user" u on u.id = z.user_id`)]).toEqual([
      { email: "anna@example.org", art: "enthaltene_mail" },
    ]);
    await t.sql`delete from zugriffe`;
    await t.sql`update zugriffsprotokoll_einstellungen set an = false`;
    expect(await contained(other, everything)).toBe(200);
  });

  it("trägt ein gesperrtes Original auf keinem Weg im Zugriffsprotokoll ein, ein freies genau einmal", async () => {
    const locked = await add(eml("Protokoll gesperrt", [`Bcc: ${BCC}`]));
    const open = await add(eml("Protokoll frei"));
    const entries = async () => [...(await t.sql`select art, dokument_id from zugriffe order by id`)];
    await t.sql`update zugriffsprotokoll_einstellungen set an = true`;
    try {
      for (const denied of [recipient, everything]) expect(await status(locked, denied)).toBe(403);
      expect((await withToken(`/api/dokumente/${locked}/datei`)).status).toBe(403);
      for (const path of ["links", "freigabe"])
        expect((await post(`/api/dokumente/${locked}/${path}`, { tage: 1 })).status).toBe(409);
      expect(Object.keys(await unzip(await zip([locked], recipient)))).toEqual(["nicht-enthalten.txt"]);
      expect(await entries()).toEqual([]);

      await unzip(await zip([locked, open], recipient));
      expect(await entries()).toEqual([{ art: "zip", dokument_id: open }]);
      await t.sql`delete from zugriffe`;
      // Wer es bekommt, steht auch darin
      expect(await status(locked, sender)).toBe(200);
      expect(await entries()).toEqual([{ art: "original", dokument_id: locked }]);
    } finally {
      await t.sql`delete from zugriffe`;
      await t.sql`update zugriffsprotokoll_einstellungen set an = false`;
    }
  });

  it("gibt sie nicht an Dritte: Link, „Öffnen mit …“ und Workflow, auch über einen älteren Link", async () => {
    const id = await add(eml("Dritte", [`Bcc: ${BCC}`]));
    const open = await add(eml("Dritte offen"));
    for (const [path, body] of [
      ["links", { tage: 1 }],
      ["freigabe", {}],
    ] as const) {
      const refused = await post(`/api/dokumente/${id}/${path}`, body);
      expect(refused.status, path).toBe(409);
      expect((await refused.json()).fehler).toMatch(/Blindkopien/);
      expect((await post(`/api/dokumente/${open}/${path}`, body)).status, path).toBe(201);
    }
    // Ein Link aus der Zeit vor der Regel: Er zeigte auf ein anderes Dokument, jetzt auf dieses
    const link = await (await post(`/api/dokumente/${open}/links`, { tage: 1 })).json();
    const path = new URL(link.url).pathname;
    expect((await t.app.request(path)).status).toBe(200);
    vi.spyOn(t.speicher, "laden").mockResolvedValueOnce(Buffer.from(eml("Alt", [`Bcc: ${BCC}`])));
    expect((await t.app.request(path)).status).toBe(409);

    const flow = await post("/api/workflows", {
      name: "Senden",
      ausloeser: "eingang",
      bedingungen: {},
      aktionen: [{ art: "senden", url: "https://empfaenger.example/", dateifeld: "file" }],
    });
    expect(flow.status, await flow.clone().text()).toBe(201);
    const { id: workflow } = await flow.json();
    for (const dokument of [id, open])
      await t.sql`insert into weitergaben (dokument_id, workflow_id, workflow_name, position)
        values (${dokument}, ${workflow}, 'Senden', 0)`;
    const sent = vi.fn(async () => new Response("ok"));
    await t.sql`update zugriffsprotokoll_einstellungen set an = true`;
    await weitergeben(t, { schluessel: t.schluessel, basisUrl: "http://localhost", abfragen: sent });
    expect(sent).toHaveBeenCalledTimes(1);
    expect([...(await t.sql`select art, dokument_id from zugriffe`)]).toEqual([{ art: "workflow", dokument_id: open }]);
    await t.sql`update zugriffsprotokoll_einstellungen set an = false`;
    expect(await t.sql`select stand, fehler from weitergaben where dokument_id = ${id}`).toEqual([
      { stand: "entfallen", fehler: expect.stringMatching(/Blindkopien/) },
    ]);
  });
});
