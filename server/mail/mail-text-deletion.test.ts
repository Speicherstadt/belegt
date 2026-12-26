import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pruefen } from "../dokumente/dokumente.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { asLegacyMail, tablesContaining } from "./test-mail-text.ts";

/*
 * Der Text einer neuen Mail steht weder in Siegel noch Audit-Log und verschwindet mit der bestätigten Löschung aus der
 * ganzen Datenbank; Kette und Siegel bleiben dabei ohne Befund.
 */
describe.skipIf(!testDatenbankUrl)("Text einer Mail und ihre Löschung", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let advisor: string;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    advisor = await zugangAnlegen(t, owner, "k@example.org", { rolle: "steuerberatung" });
  });
  afterAll(() => t?.aufraeumen());

  const eml = (subject: string, body: string, head: string[] = []) =>
    ["From: a@x.org", "To: b@x.org", `Subject: ${subject}`, ...head, "", body, ""].join("\r\n");
  async function add(raw: string): Promise<{ neu: string[]; doppelt: string[] }> {
    const form = new FormData();
    form.append("datei", new File([raw], "m.eml"));
    const res = await t.anfrage("/api/mails", { method: "POST", body: form }, owner);
    expect(res.status).toBe(201);
    return (await res.json()) as { neu: string[]; doppelt: string[] };
  }
  const post = (path: string, body: object, cookie = owner) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const classify = async (id: string, art = "frei", entstanden = "2026-01-01") =>
    expect((await post(`/api/dokumente/${id}/einordnung`, { art, entstanden })).status).toBe(201);
  /** Frei Abgelegtes löscht der Antrag sofort */
  async function remove(id: string) {
    await classify(id);
    expect((await post(`/api/dokumente/${id}/loeschung`, {})).status).toBe(201);
  }
  const mail = async (id: string) => (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();

  it("hält den Text aus Siegel und Audit-Log heraus und entfernt ihn sofort mit einer freien Löschung", async () => {
    const id = (await add(eml("Frei", "Der Zitronenfalter fliegt."))).neu[0]!;
    expect(await tablesContaining(t.sql, "zitronenfal")).toEqual(["mail_texts", "suchtexte"]);
    const [salt] = await t.sql<{ hex: string }[]>`
      select encode(salt, 'hex') as hex from mail_texts where dokument_id = ${id}`;
    expect(await tablesContaining(t.sql, salt!.hex)).toEqual(["mail_texts"]);
    expect(await pruefen(t.db)).toEqual([]);

    await remove(id);

    expect(await tablesContaining(t.sql, "zitronenfal")).toEqual([]);
    expect(await tablesContaining(t.sql, salt!.hex)).toEqual([]);
    expect(await pruefen(t.db)).toEqual([]);
    // Der Kopf bleibt als Löschnachweis, mit der Prüfsumme
    expect(await mail(id)).toMatchObject({ betreff: "Frei", text: "" });
    const [row] = await t.sql`select text, text_sha256 from mails where dokument_id = ${id}`;
    expect(row).toMatchObject({ text: null, text_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("behält den Text beim Antrag und entfernt ihn erst mit der Bestätigung der zweiten Person", async () => {
    const id = (await add(eml("Beleg", "Der Schwalbenschwanz fliegt."))).neu[0]!;
    await classify(id, "beleg", "2001-02-03");
    const request = await post(`/api/dokumente/${id}/loeschung`, {});
    expect(request.status).toBe(201);
    expect((await mail(id)).text).toContain("Schwalbenschwanz");
    expect(await tablesContaining(t.sql, "schwalbenschw")).toEqual(["mail_texts", "suchtexte"]);

    const { id: deletion } = (await request.json()) as { id: string };
    expect((await post(`/api/loeschungen/${deletion}/bestaetigen`, {}, advisor)).status).toBe(200);
    expect(await tablesContaining(t.sql, "schwalbenschw")).toEqual([]);
    expect(await pruefen(t.db)).toEqual([]);
  });

  it("nimmt dieselbe Mail nach der Löschung mit ihrem Text neu auf und hat sie vorher nur einmal", async () => {
    const raw = eml("Doppelt", "Der Trauermantel fliegt.");
    const first = (await add(raw)).neu[0]!;
    expect(await add(raw)).toMatchObject({ neu: [], doppelt: [first] });
    expect(await t.sql`select 1 from mail_texts where dokument_id = ${first}`).toHaveLength(1);
    await remove(first);
    const second = (await add(raw)).neu[0]!;
    expect((await mail(first)).text).toBe("");
    expect((await mail(second)).text).toContain("Trauermantel");
    // Gleicher Text, anderer Zufallswert: Die Prüfsummen verraten nicht, dass er gleich ist
    const sums = await t.sql`select distinct text_sha256 from mails where dokument_id in (${first}, ${second})`;
    expect(sums).toHaveLength(2);
    await remove(second);
    expect(await tablesContaining(t.sql, "trauermant")).toEqual([]);
    expect(await pruefen(t.db)).toEqual([]);
  });

  it("entfernt auch den Text einer Mail, die ohne eigene Datei in der Mail steckt", async () => {
    const inner = eml("Innen", "Das Tagpfauenauge fliegt.");
    const id = (
      await add(
        eml("Außen", ["--g", "Content-Type: text/plain", "", "Siehe unten", "--g", inner, "--g--"].join("\r\n"), [
          'Content-Type: multipart/mixed; boundary="g"',
        ]).replace("--g\r\nFrom", "--g\r\nContent-Type: message/rfc822\r\n\r\nFrom"),
      )
    ).neu[0]!;
    expect((await mail(id)).text).toMatch(/Siehe unten[\s\S]*Tagpfauenauge/);
    await remove(id);
    expect(await tablesContaining(t.sql, "tagpfauen")).toEqual([]);
    expect(await pruefen(t.db)).toEqual([]);
  });

  it("führt keine Statistik über Texte: Nach ANALYZE und Löschung steht nichts daraus in pg_stats", async () => {
    const ids = [];
    for (const n of [1, 2, 3]) ids.push((await add(eml(`Statistik ${n}`, `Der Kaisermantel${n} fliegt.`))).neu[0]!);
    const id = ids[0]!;
    const [saved] = await t.sql`select encode(salt, 'hex') as salt from mail_texts where dokument_id = ${id}`;
    await t.sql`insert into notizen (dokument_id, text, erstellt_von) values (${id}, 'Kaisermantel als Notiz', 'a')`;
    await t.sql`insert into inhalte (dokument_id, text, erechnung) values (${id}, 'Kaisermantel als Inhalt', '{"nummer": "Kaisermantel"}')`;
    await t.sql`analyze`;
    for (const each of ids) await remove(each);
    expect(await tablesContaining(t.sql, "kaisermantel")).toEqual([]);
    const statistics = await t.sql`select 1 from pg_stats where histogram_bounds::text like ${`%${saved!.salt}%`}`;
    expect(statistics).toHaveLength(0);
  });

  it("nimmt eine Mail ohne Text auf und löscht sie", async () => {
    const id = (await add("From: a@x.org\r\nTo: b@x.org\r\nSubject: Leer\r\n\r\n")).neu[0]!;
    expect(await t.sql`select text from mail_texts where dokument_id = ${id}`).toEqual([{ text: "" }]);
    expect((await mail(id)).text).toBe("");
    expect(await pruefen(t.db)).toEqual([]);
    await remove(id);
    expect(await t.sql`select 1 from mail_texts where dokument_id = ${id}`).toHaveLength(0);
    expect(await pruefen(t.db)).toEqual([]);
  });

  it("lässt den Text einer schon archivierten Mail in Zeile, Siegel und Audit-Log, ohne Befund", async () => {
    const id = await asLegacyMail(t.sql, async () => (await add(eml("Alt", "Der Aurorafalter fliegt."))).neu[0]!);
    expect((await mail(id)).text).toContain("Aurorafalter");
    await remove(id);
    // Die Grenze aus docs/fristen.md: angezeigt und gefunden wird er nicht mehr
    expect(await tablesContaining(t.sql, "aurorafal")).toEqual(["audit_log", "mails", "seal_documents"]);
    expect((await mail(id)).text).toBe("");
    expect(await pruefen(t.db)).toEqual([]);
  });
});
