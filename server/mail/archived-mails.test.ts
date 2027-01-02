import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";

/* POST /api/mails/vorhanden: welche Message-IDs der Zugang im Archiv findet (docs/api.md, „Mails im Archiv finden“) */

const PATH = "/api/mails/vorhanden";

describe.skipIf(!testDatenbankUrl)("Mails im Archiv nach Message-ID", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let employee: string;
  let readToken: string;
  let visible: string;
  let hidden: string;
  let sameId: string[];

  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const ask = (messageIds: unknown, cookie?: string) => t.anfrage(PATH, json({ messageIds }), cookie);
  const found = async (messageIds: string[], cookie = owner) => {
    const res = await ask(messageIds, cookie);
    expect(res.status).toBe(200);
    return ((await res.json()) as { vorhanden: unknown[] }).vorhanden;
  };

  async function archive(messageId: string, to: string, subject = "Angebot") {
    const form = new FormData();
    const eml = `Message-ID: ${messageId}\r\nFrom: kunde@example.net\r\nTo: ${to}\r\nSubject: ${subject}\r\n\r\nText\r\n`;
    form.append("datei", new File([eml], "mail.eml"));
    const res = await t.anfrage("/api/mails", { method: "POST", body: form }, owner);
    return ((await res.json()) as { neu: string[] }).neu[0]!;
  }
  async function remove(id: string) {
    await t.anfrage(`/api/dokumente/${id}/einordnung`, json({ art: "frei", entstanden: "2026-01-01" }), owner);
    expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, owner)).status).toBe(201);
  }

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await zugangAnlegen(t, owner, "kanzlei@example.org", { rolle: "steuerberatung" });
    employee = await zugangAnlegen(t, owner, "mia@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: { mailadressen: ["mia@example.org"], nurEigeneMails: true },
    });
    readToken = await tokenAnlegen(t, owner, "lesen");
    visible = await archive("<sichtbar@example.net>", "mia@example.org");
    hidden = await archive("<fremd@example.net>", "tom@example.org");
    await remove(await archive("<geloescht@example.net>", "mia@example.org"));
    sameId = [
      await archive("<doppelt@example.net>", "tom@example.org", "Erste"),
      await archive("<doppelt@example.net>", "mia@example.org", "Zweite"),
      await archive("<doppelt@example.net>", "mia@example.org", "Dritte"),
    ];
  });
  afterAll(() => t?.aufraeumen());

  it("nennt genau die vorhandenen mit ihrem Dokument, jede einmal", async () => {
    const ids = ["<fehlt@example.net>", "<fremd@example.net>", "<sichtbar@example.net>", "<sichtbar@example.net>"];
    const hits = await found(ids);
    expect(hits).toHaveLength(2);
    expect(hits).toEqual(
      expect.arrayContaining([
        { messageId: "<sichtbar@example.net>", dokumentId: visible },
        { messageId: "<fremd@example.net>", dokumentId: hidden },
      ]),
    );
  });

  // So liefert JMAP sie (RFC 8621, 4.1.2.5: „surrounding angle brackets ("<>") are removed“)
  it("findet eine Message-ID auch ohne spitze Klammern und nennt sie, wie gefragt wurde", async () => {
    expect(await found(["sichtbar@example.net"])).toEqual([{ messageId: "sichtbar@example.net", dokumentId: visible }]);
    const both = ["sichtbar@example.net", "<sichtbar@example.net>", "sichtbar@example.net", "fehlt@example.net"];
    const hits = await found(both);
    expect(hits).toHaveLength(2);
    expect(hits).toEqual(
      expect.arrayContaining([
        { messageId: "sichtbar@example.net", dokumentId: visible },
        { messageId: "<sichtbar@example.net>", dokumentId: visible },
      ]),
    );
  });

  it("gleicht sonst nichts an: halbe Klammern, Leerzeichen und Großschreibung sind kein Treffer", async () => {
    const id = "sichtbar@example.net";
    const wrong = [`<${id}`, `${id}>`, ` ${id}`, `${id} `, ` <${id}>`, `<<${id}>>`, id.toUpperCase(), `<${id}> <x@y>`];
    expect(await found(wrong)).toEqual([]);
  });

  it.each([
    ["mit", (id: string) => `<${id}>`],
    ["ohne", (id: string) => id],
  ])("antwortet auf fehlende, fremde und gelöschte Mails Byte für Byte gleich, %s Klammern", async (_name, form) => {
    const answers = await Promise.all(
      ["fehlt@example.net", "fremd@example.net", "geloescht@example.net"].map(form).map(async (id) => {
        const res = await ask([id], employee);
        return [res.status, Object.fromEntries(res.headers), await res.text()];
      }),
    );
    expect(answers[0]![0]).toBe(200);
    expect(answers[0]![2]).toBe('{"vorhanden":[]}');
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    const messageId = form("sichtbar@example.net");
    expect(await found([messageId], employee)).toEqual([{ messageId, dokumentId: visible }]);
  });

  it("zählt Gelöschtes auch für den Inhaber nicht als vorhanden", async () => {
    expect(await found(["<geloescht@example.net>", "geloescht@example.net"])).toEqual([]);
  });

  it("zählt eine Mail bis zur Bestätigung der Löschung durch die zweite Person als vorhanden", async () => {
    const id = await archive("<beantragt@example.net>", "mia@example.org");
    // Aufbewahrungsfrist abgelaufen, sonst lehnt Postgres den Antrag ab
    await t.anfrage(`/api/dokumente/${id}/einordnung`, json({ art: "beleg", entstanden: "2010-01-01" }), owner);
    const request = await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, owner);
    expect(request.status).toBe(201);
    expect(await found(["<beantragt@example.net>"])).toEqual([
      { messageId: "<beantragt@example.net>", dokumentId: id },
    ]);
    const { id: deletion } = (await request.json()) as { id: string };
    const confirmed = await t.anfrage(`/api/loeschungen/${deletion}/bestaetigen`, { method: "POST" }, taxAdvisor);
    expect(confirmed.status).toBe(200);
    expect(await found(["<beantragt@example.net>"])).toEqual([]);
  });

  it("nennt bei mehreren Mails mit derselben Message-ID die zuerst archivierte, die der Zugang sieht", async () => {
    const answer = (dokumentId: string) => [{ messageId: "<doppelt@example.net>", dokumentId }];
    expect(await found(["<doppelt@example.net>"])).toEqual(answer(sameId[0]!));
    expect(await found(["<doppelt@example.net>"], employee)).toEqual(answer(sameId[1]!));
    await remove(sameId[1]!);
    expect(await found(["<doppelt@example.net>"], employee)).toEqual(answer(sameId[2]!));
  });

  it("lehnt leere, zu lange und ungültige Listen ab", async () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `<${i}@example.net>`);
    expect((await ask(list(500), owner)).status).toBe(200);
    for (const wrong of [list(501), [], "<sichtbar@example.net>", [1], undefined])
      expect((await ask(wrong, owner)).status).toBe(400);
    expect((await t.anfrage(PATH, { method: "POST", body: "kein JSON" }, owner)).status).toBe(400);
    expect((await ask(["x".repeat(1024 * 1024)], owner)).status).toBe(413);
  });

  it("findet neben einer Message-ID, die es im Archiv nicht geben kann, die übrigen", async () => {
    expect(
      await found(["<a\0b@example.net>", "a\0b@example.net", "", "<>", "x".repeat(5000), "<sichtbar@example.net>"]),
    ).toHaveLength(1);
  });

  it("steht jedem offen, der Mails liest, auch einem lesenden Token, aber nicht dem Prüfer und ohne Anmeldung", async () => {
    expect(await found(["<fremd@example.net>"], taxAdvisor)).toHaveLength(1);
    const init = json({ messageIds: ["<fremd@example.net>"] });
    const withToken = await t.app.request(PATH, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${readToken}` },
    });
    expect(await withToken.json()).toEqual({ vorhanden: [{ messageId: "<fremd@example.net>", dokumentId: hidden }] });
    const auditor = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2020-01-01", bis: "2099-12-31" },
    });
    expect((await ask(["<fremd@example.net>"], auditor)).status).toBe(403);
    expect((await ask(["<fremd@example.net>"])).status).toBe(401);
  });
});

/*
 * 100.000 Mails, jede mit einem von drei gemeinsamen Logos: Eine volle Liste bleibt schnell, auch mit Sichtbereich.
 * Es zählt der beste von drei Läufen, damit ein ausgelasteter Rechner nicht rot wird. Gemessen sind es unter 100 ms; mit
 * JIT oder einer Sicht, die das ganze Archiv durchgeht, waren es 550 bis 1.100 ms.
 */
describe.skipIf(!testDatenbankUrl)("Message-IDs in einem großen Archiv", () => {
  const LIMIT_MS = 500;
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let employee: string;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const tag = await t.anfrage(
      "/api/tags",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Personal" }) },
      owner,
    );
    employee = await zugangAnlegen(t, owner, "mia@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: {
        mailadressen: ["mia@example.org"],
        nurEigeneMails: true,
        ohneTags: [((await tag.json()) as { id: string }).id],
      },
    });
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const id = (n: string) => tx.unsafe(`('00000000-0000-4000-8000-' || lpad(to_hex(${n}), 12, '0'))::uuid`);
      await tx`insert into dokumente (id, sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
        select ${id("i")}, lpad(to_hex(i), 64, '0'), 1, 'message/rfc822', 'm' || i, 'mail', now() from generate_series(1, 100003) i`;
      await tx`insert into mails (dokument_id, message_id, verweise, von, an, kopie, betreff, text)
        select ${id("i")}, '<' || i || '@example.net>', '{}', 'kunde@example.net',
               array[case when i % 2 = 0 then 'mia@example.org' else 'tom@example.org' end], '{}', 'B' || i, 'Text'
          from generate_series(1, 100000) i`;
      await tx`insert into mail_verweise (mail_dokument_id, dokument_id, dateiname, eingebettet)
        select ${id("i")}, ${id("100001 + i % 3")}, 'logo.png', true from generate_series(1, 100000) i`;
      // Rundmails an mia@example.org, je zwanzigmal im Archiv: Jedes Postfach hat eigene Kopfzeilen, also eine eigene Datei
      await tx`insert into dokumente (id, sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
        select ${id("i")}, lpad(to_hex(i), 64, '0'), 1, 'message/rfc822', 'm' || i, 'mail', now() from generate_series(200000, 209999) i`;
      await tx`insert into mails (dokument_id, message_id, verweise, von, an, kopie, betreff, text)
        select ${id("i")}, '<rund-' || i % 500 || '@example.net>', '{}', 'kunde@example.net', '{mia@example.org}', '{}', 'B' || i, 'Text'
          from generate_series(200000, 209999) i`;
    });
    await t.sql`analyze`;
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  async function expectFast(messageIds: string[], cookie: string, expected: number) {
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageIds }),
    };
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const { vorhanden } = (await (await t.anfrage(PATH, init, cookie)).json()) as { vorhanden: unknown[] };
      times.push(performance.now() - start);
      expect(vorhanden).toHaveLength(expected);
    }
    expect(Math.min(...times)).toBeLessThan(LIMIT_MS);
  }

  it.each([
    ["Inhaber", () => owner, 250, (id: string) => `<${id}>`],
    ["Inhaber, ohne Klammern", () => owner, 250, (id: string) => id],
    ["Mitarbeiter mit Sichtbereich", () => employee, 125, (id: string) => `<${id}>`],
    ["Mitarbeiter mit Sichtbereich, ohne Klammern", () => employee, 125, (id: string) => id],
  ])("beantwortet 500 Message-IDs zügig: %s", async (_name, cookie, expected, form) => {
    // Die Hälfte gibt es, davon geht jede zweite an mia@example.org
    const messageIds = Array.from({ length: 250 }, (_, i) => [
      form(`${i * 399 + 1}@example.net`),
      form(`fehlt-${i}@example.net`),
    ]);
    await expectFast(messageIds.flat(), cookie(), expected);
  });

  it("beantwortet 500 Message-IDs zügig, die in zwanzig Postfächern lagen", async () => {
    const messageIds = Array.from({ length: 500 }, (_, i) => `<rund-${i}@example.net>`);
    await expectFast(messageIds, employee, 500);
  }, 30_000);
});
