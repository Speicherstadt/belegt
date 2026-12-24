import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mailAufnehmen } from "../mail/import.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";

/** Eine Mail als .eml; attachment ist ein Anhang, inline ein im Text eingebettetes Bild */
function eml(m: {
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text?: string;
  attachment?: string;
  inline?: string;
}) {
  const part = (disposition: string, content: string) => [
    "--g",
    "Content-Type: application/octet-stream",
    `Content-Disposition: ${disposition}; filename="${content}"`,
    "Content-ID: <teil@example.org>",
    "",
    content,
  ];
  return new TextEncoder().encode(
    [
      `From: ${m.from}`,
      `To: ${m.to}`,
      ...(m.cc ? [`Cc: ${m.cc}`] : []),
      ...(m.bcc ? [`Bcc: ${m.bcc}`] : []),
      `Subject: ${m.subject}`,
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain; charset=utf-8",
      "",
      m.text ?? "Guten Tag",
      ...(m.attachment ? part("attachment", m.attachment) : []),
      ...(m.inline ? part("inline", m.inline) : []),
      "--g--",
      "",
    ].join("\r\n"),
  );
}

describe.skipIf(!testDatenbankUrl)("Mails nach Von, An, Betreff und Anhang filtern gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const ids: Record<string, string> = {};

  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const add = async (name: string, m: Parameters<typeof eml>[0], recipients?: string[]) => {
    const envelope = recipients && { sender: "mueller@example.org", recipients };
    ids[name] = (await mailAufnehmen(t, eml(m), "mail", "test", envelope && { envelope })).id;
  };
  /** Namen der Treffer; die Gesamtzahl in X-Gesamt muss dazu passen */
  const list = async (query: string | Record<string, string>, cookie = owner) => {
    const res = await t.anfrage(`/api/dokumente?${new URLSearchParams(query)}`, {}, cookie);
    expect(res.status).toBe(200);
    const found = (await res.json()) as { id: string; dateiname: string }[];
    expect(res.headers.get("x-gesamt")).toBe(String(found.length));
    return found.map((d) => Object.keys(ids).find((n) => ids[n] === d.id) ?? d.dateiname).sort();
  };
  const classify = async (name: string, entstanden: string) => {
    const res = await t.anfrage(`/api/dokumente/${ids[name]}/einordnung`, json({ art: "frei", entstanden }), owner);
    expect(res.status).toBe(201);
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const base = { from: "Herr M <Mueller@example.org>", to: "schmidt@example.com" };
    await add("maerz", { ...base, subject: "Bauplan Lager", attachment: "plan-maerz.txt" });
    await add("april", { ...base, subject: "Bauplan Büro", attachment: "plan-april.txt" });
    await add("ohneAnhang", { ...base, subject: "Terminfrage" });
    await add("logo", { ...base, subject: "Mit Logo", inline: "logo.png" });
    await add("nurImText", {
      from: "weber@example.net",
      to: "info@example.org",
      subject: "Rückfrage 100%",
      text: "Gruß an mueller@example.org und schmidt@example.com",
      attachment: "text.txt",
    });
    await add("cc", { from: "weber@example.net", to: "info@example.org", cc: "schmidt@example.com", subject: "Kopie" });
    // Derselbe Anhang wie „maerz“: Er wird kein zweites Dokument, die Mail verweist nur darauf
    await add("verweis", {
      from: "weber@example.net",
      to: "a_b@example.org",
      subject: "W",
      attachment: "plan-maerz.txt",
    });
    await add(
      "bcc",
      { from: "weber@example.net", to: "axb@example.org", bcc: "kopfzeile@geheim.example", subject: "Angebot" },
      ["axb@example.org", "umschlag@geheim.example"],
    );
    await classify("maerz", "2026-03-10");
    await classify("april", "2026-04-10");
    await classify("ohneAnhang", "2026-03-11");
    await classify("logo", "2026-03-12");
    await classify("nurImText", "2026-03-13");
    await classify("bcc", "2026-05-05");
  });
  afterAll(() => t?.aufraeumen());

  it("„von mueller, an schmidt, mit Anhang, März“ trifft genau eine Mail, über Filter und Kürzel gleich", async () => {
    const march = { entstandenVon: "2026-03-01", entstandenBis: "2026-03-31" };
    expect(await list({ ...march, mailFrom: "mueller", mailTo: "schmidt", mailAttachment: "1" })).toEqual(["maerz"]);
    expect(await list({ ...march, suche: "von:mueller an:schmidt anhang:ja" })).toEqual(["maerz"]);
    expect(await list({ ...march, suche: "from:mueller to:schmidt attachment:yes" })).toEqual(["maerz"]);
    // Filter und Kürzel zusammen: beide gelten
    expect(await list({ suche: "von:mueller anhang:ja", mailFrom: "example.org", mailSubject: "büro" })).toEqual([
      "april",
    ]);
    expect(await list({ suche: "von:mueller", mailFrom: "weber" })).toEqual([]);
  });

  it("„Von“ trifft Adresse, Domain und Teile davon, nicht den Text, und zeigt Mails statt ihrer Anhänge", async () => {
    const mueller = ["april", "logo", "maerz", "ohneAnhang"];
    expect(await list({ mailFrom: "mueller" })).toEqual(mueller);
    expect(await list({ mailFrom: "MUELLER@example.org" })).toEqual(mueller);
    expect(await list({ suche: "von:@example.org" })).toEqual(mueller);
  });

  it("„An“ schließt Cc ein und findet Mails aus dem Bestand, deren Cc unbekannt ist", async () => {
    expect(await list({ mailTo: "schmidt" })).toEqual(["april", "cc", "logo", "maerz", "ohneAnhang"]);
    // Bestand vor der Spalte kopie: NULL. mails ist versiegelt, deshalb eine neue Zeile ohne Cc
    const [d] = await t.sql`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
      values (${"a".repeat(64)}, 1, 'message/rfc822', 'alt.eml', 'mail') returning id`;
    ids.alt = d!.id;
    await t.sql`insert into mails (dokument_id, verweise, von, an, betreff, text)
      values (${ids.alt!}, '{}', 'x@example.org', '{alt@example.com}', 'Alt', '')`;
    expect(await list({ mailTo: "alt@example.com" })).toEqual(["alt"]);
  });

  it("„mit Anhang“ zählt auch einen, der schon im Archiv lag, eingebettete Bilder nicht", async () => {
    const attached = ["april", "maerz", "nurImText", "verweis"];
    expect(await list({ mailAttachment: "1" })).toEqual(attached);
    // Dasselbe Logo in einer zweiten Mail: Sie verweist nur darauf, eingebettet bleibt es
    await add("logoVerweis", { from: "logo@example.net", to: "x@example.net", subject: "Logo", inline: "logo.png" });
    expect(await t.sql`select eingebettet from mail_verweise where mail_dokument_id = ${ids.logoVerweis!}`).toEqual([
      { eingebettet: true },
    ]);
    expect(await list({ mailAttachment: "1" })).toEqual(attached);
  });

  it("nimmt % und _ wörtlich, Umlaute ohne Unterschied zwischen groß und klein", async () => {
    expect(await list({ mailSubject: "100%" })).toEqual(["nurImText"]);
    expect(await list({ mailSubject: "%" })).toEqual(["nurImText"]);
    expect(await list({ mailTo: "a_b@" })).toEqual(["verweis"]);
    expect(await list({ suche: 'betreff:"RÜCKFRAGE 100%"' })).toEqual(["nurImText"]);
  });

  it("wirkt zusammen mit dem Volltext und lässt Unbekanntes als Suchtext stehen", async () => {
    expect(await list({ suche: "Bauplan von:mueller" })).toEqual(["april", "maerz"]);
    expect(await list({ suche: "Terminfrage von:weber" })).toEqual([]);
    expect(await list({ suche: "firma:mueller" })).toEqual([]);
  });

  describe("Empfänger, die nur im Umschlag stehen", () => {
    const queries = [
      "mailTo=umschlag@geheim.example",
      "suche=an:UMSCHLAG@geheim.example",
      "suche=to:umschlag",
      "suche=Angebot an:umschlag",
    ];

    it("finden Inhaber und Steuerberatung mit Filter und Kürzel", async () => {
      const advisor = await zugangAnlegen(t, owner, "kanzlei@example.org", { rolle: "steuerberatung" });
      for (const cookie of [owner, advisor])
        for (const query of queries) expect(await list(query, cookie), query).toEqual(["bcc"]);
    });

    it("findet ein Prüfer nur in seinem Zeitraum", async () => {
      const auditor = (email: string, month: string) =>
        zugangAnlegen(t, owner, email, {
          rolle: "pruefer",
          zeitraum: { von: `2026-${month}-01`, bis: `2026-${month}-28` },
        });
      const may = await auditor("mai@example.org", "05");
      const june = await auditor("juni@example.org", "06");
      for (const query of queries) {
        expect(await list(query, may), query).toEqual(["bcc"]);
        expect(await list(query, june), query).toEqual([]);
      }
    });

    it("findet ein Mitarbeiter nie, auch nicht über Trefferzahl oder gespeicherte Ansicht", async () => {
      const parameter = { mailTo: "umschlag@geheim.example" };
      const save = (view: object, cookie: string) => t.anfrage("/api/ansichten", json({ ...view, parameter }), cookie);
      expect((await save({ name: "Für alle", fuerAlle: true }, owner)).status).toBe(201);
      for (const recht of ["lesen", "bearbeiten"] as const) {
        const employee = await zugangAnlegen(t, owner, `${recht}@example.org`, {
          rolle: "mitarbeiter",
          recht,
          sichtbereich: { ohneOrdnung: true },
        });
        // Die Mail selbst sieht er und findet sie über ihre Kopfzeile
        expect(await list("mailTo=axb@example.org", employee)).toEqual(["bcc"]);
        for (const query of queries) expect(await list(query, employee), query).toEqual([]);
        expect((await save({ name: "Eigene" }, employee)).status).toBe(201);
        const views = await (await t.anfrage("/api/ansichten", {}, employee)).json();
        expect(views).toHaveLength(2);
        for (const view of views) expect(await list(view.parameter, employee), view.name).toEqual([]);
      }
    });

    it("findet kein API-Token", async () => {
      for (const recht of ["lesen", "schreiben"] as const) {
        const headers = { authorization: `Bearer ${await tokenAnlegen(t, owner, recht)}` };
        const search = async (query: string) => {
          const res = await t.app.request(`/api/dokumente?${new URLSearchParams(query)}`, { headers });
          return [res.headers.get("x-gesamt"), ((await res.json()) as unknown[]).length];
        };
        expect(await search("mailTo=axb@example.org")).toEqual(["1", 1]);
        for (const query of queries) expect(await search(query), query).toEqual(["0", 0]);
      }
    });

    it("findet der Volltext nicht und eine Zeile Bcc: in der Mail auch der Filter nicht", async () => {
      for (const query of ["suche=umschlag@geheim.example", "mailTo=kopfzeile@geheim.example"])
        expect(await list(query), query).toEqual([]);
    });
  });

  it("lehnt leere und unpassende Werte ab", async () => {
    for (const query of ["mailFrom=", "mailTo=%20", "mailAttachment=ja", `mailSubject=${"x".repeat(501)}`])
      expect((await t.anfrage(`/api/dokumente?${query}`, {}, owner)).status, query).toBe(400);
  });

  it("fasst gleiche Kürzel zusammen und nimmt höchstens zehn verschiedene, mit dem Filter gezählt", async () => {
    const shortcuts = (n: number) => Array.from({ length: n }, (_, i) => `an:${i}@nirgends.example`).join(" ");
    expect(await list({ suche: "von:mueller VON:Mueller ".repeat(1500) })).toEqual(await list({ mailFrom: "mueller" }));
    expect(await list({ suche: shortcuts(10) })).toEqual([]);
    const tooMany: Record<string, string>[] = [
      { suche: shortcuts(11) },
      { suche: shortcuts(3000) },
      { suche: `${shortcuts(9)} anhang:ja`, mailFrom: "mueller" },
    ];
    for (const query of tooMany) {
      const res = await t.anfrage(`/api/dokumente?${new URLSearchParams(query)}`, {}, owner);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        fehler: "Zu viele Angaben zu Mails: höchstens 10 je Suche, Kürzel und Filter zusammen",
        code: "too_many_mail_filters",
      });
    }
  });

  it("Mitarbeiter und Prüfer finden nur, was sie ohnehin sehen", async () => {
    const { id: tag } = await (await t.anfrage("/api/tags", json({ name: "Bau" }), owner)).json();
    const [attachment] = await t.sql`
      select anhang_dokument_id as id from mail_anhaenge where mail_dokument_id = ${ids.april!}`;
    // „ohneAnhang“ ganz; von „maerz“ nur die Mail ohne ihren Anhang, von „april“ nur den Anhang ohne seine Mail
    for (const id of [ids.ohneAnhang!, ids.maerz!, attachment!.id])
      expect((await t.anfrage(`/api/dokumente/${id}/ordnung`, json({ tagsHinzu: [tag] }), owner)).status).toBe(200);
    const employee = await zugangAnlegen(t, owner, "max@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: { tags: [tag] },
    });
    expect(await list({}, employee)).toEqual(["ohneAnhang", "plan-april.txt"]);
    for (const query of ["mailFrom=mueller", "suche=von:mueller", "suche=an:schmidt"])
      expect(await list(query, employee)).toEqual(["ohneAnhang"]);
    for (const query of ["mailAttachment=1", "suche=anhang:ja", "suche=betreff:Bauplan"])
      expect(await list(query, employee)).toEqual([]);

    const auditor = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2026-04-01", bis: "2026-04-30" },
    });
    // Der Anhang von „april“ ist heute eingegangen, liegt also außerhalb: Die Mail ist damit unsichtbar
    expect(await list({ mailFrom: "mueller" }, auditor)).toEqual([]);
    expect(
      (
        await t.anfrage(
          `/api/dokumente/${attachment!.id}/einordnung`,
          json({ art: "frei", entstanden: "2026-04-10" }),
          owner,
        )
      ).status,
    ).toBe(201);
    expect(await list({ mailFrom: "mueller" }, auditor)).toEqual(["april"]);
    expect(await list({ suche: "von:mueller anhang:ja" }, auditor)).toEqual(["april"]);
  });

  it("gilt mit API-Token und in MCP gleich", async () => {
    const token = await tokenAnlegen(t, owner, "lesen");
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    };
    const search = async (args: object) => {
      const res = await t.app.request("/api/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "dokumente_suchen", arguments: args },
        }),
      });
      const body = await res.json();
      if (body.result?.isError) return body.result.content[0].text;
      return body.result?.structuredContent?.ergebnis?.map((d: { id: string }) => d.id).sort() ?? body;
    };
    const expected = [ids.april, ids.maerz].sort();
    expect(
      await search({ mailFrom: "mueller", mailTo: "schmidt", mailSubject: "bauplan", mailAttachment: true }),
    ).toEqual(expected);
    expect(await search({ suche: "von:mueller an:schmidt betreff:bauplan anhang:ja" })).toEqual(expected);
    expect(await search({ mailTo: "geheim.example" })).toEqual([]);
    const eleven = Array.from({ length: 11 }, (_, i) => `an:${i}`).join(" ");
    expect(await search({ suche: eleven })).toContain("höchstens 10 je Suche");
    const rest = await t.app.request("/api/dokumente?mailFrom=mueller&mailAttachment=1", { headers });
    expect(rest.headers.get("x-gesamt")).toBe("2");
  });

  it("eine gespeicherte Ansicht behält den Mail-Filter", async () => {
    const parameter = { mailFrom: "mueller", mailTo: "schmidt", mailSubject: "Lager", mailAttachment: "1" };
    const res = await t.anfrage("/api/ansichten", json({ name: "Müller", parameter }), owner);
    expect(res.status).toBe(201);
    const views = await (await t.anfrage("/api/ansichten", {}, owner)).json();
    expect(views.find((v: { name: string }) => v.name === "Müller").parameter).toEqual(parameter);
  });
});
