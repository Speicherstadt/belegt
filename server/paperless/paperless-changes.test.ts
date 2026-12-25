import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { naechsterImport } from "./ausfuehren.ts";
import { type TestPaperless, testPaperless } from "./test-paperless.ts";

/* Jemand arbeitet in Paperless-ngx weiter, während Belegt importiert: Die Seiten der Liste verschieben sich */
describe.skipIf(!testDatenbankUrl)("Import aus Paperless-ngx während jemand dort löscht", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  const post = (path: string, body?: unknown) =>
    t.anfrage(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      cookie,
    );
  async function importAll(p: TestPaperless) {
    const res = await post("/api/paperless/quellen", { name: "Alt", url: p.url, token: p.token });
    const { id } = (await res.json()) as { id: string };
    const run = (await (await post(`/api/paperless/quellen/${id}/starten`)).json()) as { id: string };
    const result = await naechsterImport(t, { schluessel: t.schluessel });
    const entries = await t.sql`
      select paperless_id::int as id from import_eintraege where import_id = ${run.id} and ergebnis = 'uebernommen'`;
    return { status: result?.status, ids: entries.map((e) => e.id as number).sort((a, b) => a - b) };
  }

  it.each([
    ["vorn gelöscht: das nächste rückt auf die schon gelesene Seite", 2, [1], [1, 2, 3, 4, 5, 6]],
    ["hinten gelöscht: die angekündigte Seite gibt es nicht mehr", 4, [5, 6], [1, 2, 3, 4]],
  ])("%s", async (name, at, removed, expected) => {
    const p = await testPaperless({
      seitenGroesse: 2,
      dokumente: Array.from({ length: 6 }, (_, i) => ({
        id: i + 1,
        title: `Dokument ${i + 1}`,
        original: new TextEncoder().encode(`%PDF-1.4\n% ${name} ${i + 1}\n`),
      })),
    });
    p.beimDownload = (id) => {
      if (id === at) p.dokumente = p.dokumente.filter((d) => !(removed as number[]).includes(d.id));
    };
    try {
      expect(await importAll(p)).toEqual({ status: "fertig", ids: expected });
    } finally {
      await p.beenden();
    }
  });
});
