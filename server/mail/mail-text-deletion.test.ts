import { chmod, writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

/*
 * Der Text einer Mail ist mit der bestätigten Löschung in keiner Tabelle mehr, auch nicht in Siegel und Audit-Log
 * (docs/fristen.md#loeschen). Bis dahin geht alles wie sonst, und Kette und Siegel gelten vorher wie nachher.
 */
describe.skipIf(!testDatenbankUrl)("Text einer Mail in der Datenbank", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let advisor: string;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    advisor = await zugangAnlegen(t, owner, "k@example.org", { rolle: "steuerberatung" });
  });
  afterAll(() => t?.aufraeumen());

  const importMail = async (word: string): Promise<string> => {
    const form = new FormData();
    const eml = `From: a@x.org\r\nTo: b@x.org\r\nSubject: Betreff-${word}\r\n\r\nInhalt ${word}\r\n`;
    form.append("datei", new File([eml], "m.eml"));
    return (await (await t.anfrage("/api/mails", { method: "POST", body: form }, owner)).json()).neu[0];
  };
  const post = (path: string, cookie: string, body?: unknown) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  /** Jede Tabelle, in der der Text irgendwo steht, gleich in welcher Spalte */
  const tablesWith = async (text: string): Promise<string[]> => {
    const tables = await t.sql<{ name: string }[]>`
      select c.oid::regclass::text as name from pg_class c
       where c.relkind in ('r', 'p') and c.relnamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
         and c.relnamespace::regnamespace::text not like 'pg\\_%' order by 1`;
    const found: string[] = [];
    for (const { name } of tables) {
      const [row] = await t.sql.unsafe(`select 1 from ${name} x where strpos(to_jsonb(x)::text, $1) > 0 limit 1`, [
        text,
      ]);
      if (row) found.push(name);
    }
    return found;
  };
  const problems = async () => [...(await t.sql`select * from belegt_integrity_problems(100)`)];

  it("ist nach der bestätigten Löschung in keiner Tabelle mehr, Kette und Siegel bleiben gültig", async () => {
    const id = await importMail("Fristgeheim");
    await post(`/api/dokumente/${id}/einordnung`, owner, { art: "geschaeftsbrief", entstanden: "2015-03-01" });
    expect(await tablesWith("Inhalt Fristgeheim")).toEqual(["inhalte", "suchtexte"]);
    expect(await problems()).toEqual([]);

    const request = await post(`/api/dokumente/${id}/loeschung`, owner);
    expect(request.status).toBe(201);
    // Beantragt ist noch nicht gelöscht
    expect(await tablesWith("Inhalt Fristgeheim")).toEqual(["inhalte", "suchtexte"]);
    expect((await post(`/api/loeschungen/${(await request.json()).id}/bestaetigen`, advisor)).status).toBe(200);

    expect(await tablesWith("Inhalt Fristgeheim")).toEqual([]);
    expect(await problems()).toEqual([]);
    // Der Nachweis bleibt: Kopf der Mail und Hash des Originals
    expect(await tablesWith("Betreff-Fristgeheim")).toEqual(
      expect.arrayContaining(["audit_log", "dokumente", "mails"]),
    );
  });

  it("zeigt und findet ihn bis dahin, und ein verändertes Original fällt weiter auf", async () => {
    const id = await importMail("Sichtbar");
    const mail = await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();
    expect(mail).toMatchObject({ betreff: "Betreff-Sichtbar", text: expect.stringContaining("Inhalt Sichtbar") });
    const [hit] = await (await t.anfrage("/api/dokumente?suche=Inhalt+Sichtbar", {}, owner)).json();
    expect(hit).toMatchObject({ id, ausschnitt: expect.stringContaining("Sichtbar") });

    const [{ sha256 }] = (await t.sql`select sha256 from dokumente where id = ${id}`) as unknown as [
      { sha256: string },
    ];
    expect(await t.speicher.pruefen(sha256)).toBe("ok");
    await chmod(t.speicher.pfad(sha256), 0o600);
    await writeFile(t.speicher.pfad(sha256), "From: a@x.org\r\n\r\nverändert\r\n");
    const check = await (await t.anfrage("/api/pruefung?dateien=1", {}, owner)).json();
    expect(check.befunde).toEqual([expect.objectContaining({ art: "datei" })]);
  });
});
