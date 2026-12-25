import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Datenbank } from "../db/client.ts";
import { inhalteErzeugen } from "../inhalt/inhalt.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { similarDocuments } from "./similar.ts";

describe.skipIf(!testDatenbankUrl)("Ähnliche Dokumente gegen Postgres", { timeout: 30_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const request = (path: string, init: RequestInit = {}, c = cookie) => t.anfrage(path, init, c);
  const post = (path: string, body?: unknown) =>
    request(
      path,
      body === undefined
        ? { method: "POST" }
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  const upload = async (name: string, text: string, createdOn: string, kind = "frei") => {
    const f = new FormData();
    f.append("datei", new File([new TextEncoder().encode(text)], name));
    const d = (await (await request("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
    await post(`/api/dokumente/${d.id}/einordnung`, { art: kind, entstanden: createdOn });
    return d.id;
  };
  const similar = async (id: string, c = cookie) =>
    ((await (await request(`/api/dokumente/${id}/aehnliche`, {}, c)).json()) as { id: string }[]).map((d) => d.id);

  let january: string;
  let february: string;
  let water: string;
  let rent: string;
  let car: string;

  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
    january = await upload(
      "strom-januar.txt",
      "Stromrechnung Stadtwerke Musterstadt Abschlag Januar Zählerstand Kilowattstunden Arbeitspreis",
      "2024-01-15",
    );
    february = await upload(
      "strom-februar.txt",
      "Stromrechnung Stadtwerke Musterstadt Abschlag Februar Zählerstand Kilowattstunden Arbeitspreis",
      "2024-02-15",
    );
    water = await upload("wasser.txt", "Wasserrechnung Stadtwerke Musterstadt Abwasser Gebühren", "2022-03-01");
    rent = await upload("miete.txt", "Mietvertrag Wohnung Gartenstraße Kaution Nebenkosten", "2024-04-01");
    car = await upload("kfz.txt", "Kfz Versicherung Beitrag Haftpflicht Vollkasko", "2024-05-01");
    while ((await inhalteErzeugen(t)).gelesen > 0);
  });
  afterAll(() => t?.aufraeumen());

  it("ordnet nach Ähnlichkeit, ohne das Dokument selbst und ohne Unverwandtes", async () => {
    const hits = await similar(january);
    expect(hits.slice(0, 2)).toEqual([february, water]);
    expect(hits).not.toContain(january);
    expect(hits).not.toContain(rent);
    expect(hits).not.toContain(car);
    // Nichts Gemeinsames: keine Treffer
    expect(await similar(car)).toEqual([]);
    expect((await request("/api/dokumente/00000000-0000-4000-8000-000000000000/aehnliche")).status).toBe(404);
  });

  it("nennt höchstens fünf", async () => {
    for (let i = 0; i < 6; i++)
      await upload(`strom-${i}.txt`, `Stromrechnung Stadtwerke Musterstadt Abschlag Monat${i}`, "2024-06-01");
    while ((await inhalteErzeugen(t)).gelesen > 0);
    expect(await similar(january)).toHaveLength(5);
  });

  it("zeigt Prüfern nur Dokumente ihres Zeitraums, Tokens mit dem Recht lesen alle", async () => {
    const auditor = await zugangAnlegen(t, cookie, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2024-01-01", bis: "2024-03-31" },
    });
    expect(await similar(january, auditor)).toEqual([february]);
    const token = await tokenAnlegen(t, cookie, "lesen");
    const res = await t.anfrage(`/api/dokumente/${january}/aehnliche`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(((await res.json()) as { id: string }[]).map((d) => d.id)).toContain(february);
  });

  it("wertet bei Anhängen fremder Mails nur deren eigenen Text aus", async () => {
    const letter = await upload("brief.txt", "Kündigung Mustermann Abfindung", "2024-07-01");
    const file = await upload("liste.txt", "Inventar Regal", "2024-07-01");
    const mail = await upload("nachricht.txt", "Hallo", "2024-07-01");
    while ((await inhalteErzeugen(t)).gelesen > 0);
    const tag = await t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      await tx`insert into mails (dokument_id, verweise, von, an, kopie, betreff, text)
        values (${mail}, '{}', 'chef@example.org', '{}', '{}', 'Kündigung Mustermann Abfindung', 'x')`;
      await tx`insert into mail_anhaenge (mail_dokument_id, anhang_dokument_id, eingebettet) values (${mail}, ${file}, false)`;
      const [{ id }] = (await tx`insert into tags (name) values ('Büro') returning id`) as unknown as [{ id: string }];
      for (const d of [letter, file]) await tx`insert into dokument_tags (dokument_id, tag_id) values (${d}, ${id})`;
      // Das gemeinsame Tag soll nicht schon für sich ähnlich machen
      await tx`update suchtexte set text = replace(text, 'Büro', '') where dokument_id in (${letter}, ${file})`;
      return id;
    });
    const db = drizzle(t.sql) as unknown as Datenbank;
    const own = async (id: string, sicht?: Parameters<typeof similarDocuments>[2]) =>
      (await similarDocuments(db, id, sicht)).map((d) => d.id);
    const leer = { dokumenttypen: [], korrespondenten: [], ohneTags: [], ohneOrdnung: false };
    const sicht = { nutzerId: "x", bereich: { ...leer, tags: [tag] } };
    expect(await own(letter)).toContain(file);
    expect(await own(file)).toContain(letter);
    expect(await own(letter, { sicht })).toEqual([]);
    expect(await own(file, { sicht })).not.toContain(letter);
  });

  it("lässt gelöschte Dokumente weg", async () => {
    expect((await post(`/api/dokumente/${february}/loeschung`)).status).toBe(201);
    expect(await similar(january)).not.toContain(february);
  });
});
