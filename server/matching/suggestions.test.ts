import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractPendingContent } from "../content/content.ts";
import { klassifikatorLernen } from "../lernen/lernen.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { createMatchingSuggestions } from "./suggestions.ts";

const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

type Suggestion = {
  zuordnung: {
    korrespondent: { id: string; name: string } | null;
    dokumenttyp: { id: string; name: string } | null;
    tags: { id: string; name: string }[];
    uebersprungen: string[];
  } | null;
  gelernt: {
    art: { wert: string; anzahl: number } | null;
    korrespondent: { id: string; name: string; anzahl: number; woerter: string[]; sicherheit: number } | null;
    dokumenttyp: { id: string; name: string } | null;
    tags: { id: string; name: string }[];
  } | null;
};

describe.skipIf(!testDatenbankUrl)("Zuordnungsregeln und gelernte Vorschläge gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const asUser =
    (cookie: string) =>
    (path: string, init: RequestInit = {}) =>
      t.anfrage(path, init, cookie);
  const upload = async (content: string, name: string) => {
    const f = new FormData();
    f.append("datei", new File([content], name, { type: "text/plain" }));
    return (await (await asUser(owner)("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
  };
  const create = async (path: string, body: object) => {
    const res = await asUser(owner)(path, json(body));
    expect(res.status, JSON.stringify(body)).toBe(201);
    return (await res.json()) as { id: string };
  };
  const suggestion = async (id: string) =>
    (await (await asUser(owner)(`/api/dokumente/${id}/vorschlag`)).json()) as Suggestion;
  /** Was der Worker nach dem Eingang tut: Text lesen, dann die Zuordnungsregeln */
  const worker = async () => {
    await extractPendingContent(t, { ocr: false });
    return createMatchingSuggestions(t.db, { ocr: false });
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("Zuordnungsregeln schlagen Korrespondent, Dokumenttyp und Tags vor, sobald der Text gelesen ist", async () => {
    const telecom = await create("/api/korrespondenten", {
      name: "Telekom",
      abgleich: "irgendein_wort",
      abgleichText: "telekom magenta",
    });
    await create("/api/korrespondenten", { name: "Vodafone", abgleich: "exakt", abgleichText: "Vodafone GmbH" });
    const documentType = await create("/api/dokumenttypen", {
      name: "Rechnung",
      abgleich: "regex",
      abgleichText: "rechnung\\s+nr\\.?\\s*\\d+",
    });
    const phone = await create("/api/tags", {
      name: "Handy",
      abgleich: "unscharf",
      abgleichText: "Mobilfunk Vertrag",
    });
    await create("/api/tags", { name: "Strom", abgleich: "alle_woerter", abgleichText: "strom zählerstand" });
    // Ein Ausdruck mit katastrophalem Backtracking trifft nicht und hält die anderen nicht auf
    await create("/api/tags", { name: "Langsam", abgleich: "regex", abgleichText: "(a+)+$" });

    const d = await upload(`${"a".repeat(40)}!\nIhre MAGENTA Rechnung Nr. 4711 für den Mobilfunk-Vertrag`, "brief.txt");
    // Vor dem Lesen des Texts gibt es nichts auszuwerten
    expect(await createMatchingSuggestions(t.db, { ocr: false })).toEqual({ ausgewertet: 0, treffer: 0 });
    expect(await worker()).toEqual({ ausgewertet: 1, treffer: 1 });
    const v = await suggestion(d.id);
    expect(v.zuordnung).toEqual({
      korrespondent: { id: telecom.id, name: "Telekom" },
      dokumenttyp: { id: documentType.id, name: "Rechnung" },
      tags: [{ id: phone.id, name: "Handy", farbe: "grau" }],
      felder: [],
      uebersprungen: expect.any(Array),
    });
    // Ausgewertet wird einmal; gesetzt ist nichts
    expect(await worker()).toEqual({ ausgewertet: 0, treffer: 0 });
    const doc = await (await asUser(owner)(`/api/dokumente/${d.id}`)).json();
    expect(doc.korrespondent).toBeNull();
    expect(doc.tags).toEqual([]);

    // Übernehmen setzt die Ordnung über die gewohnte Änderung
    const ok = await asUser(owner)(
      `/api/dokumente/${d.id}/ordnung`,
      json({ korrespondent: telecom.id, dokumenttyp: documentType.id, tagsHinzu: [phone.id] }),
    );
    expect((await ok.json()).korrespondent).toEqual({ id: telecom.id, name: "Telekom" });
  });

  it("meldet einen Ausdruck über dem Zeitlimit und wertet nach einer geänderten Regel den Eingang neu aus", async () => {
    const d = await upload(`${"a".repeat(40)}!`, "langsam.txt");
    await worker();
    expect((await suggestion(d.id)).zuordnung).toBeNull();
    const [z] = await t.sql`select vorschlag from zuordnung_vorschlaege where dokument_id = ${d.id}`;
    expect(z!.vorschlag.uebersprungen).toContain("Langsam");

    const [slow] = await t.sql`select id from tags where name = 'Langsam'`;
    await asUser(owner)(`/api/tags/${slow!.id}`, json({ abgleich: "regex", abgleichText: "a{10}!" }, "PATCH"));
    expect(await t.sql`select 1 from zuordnung_vorschlaege where dokument_id = ${d.id}`).toHaveLength(0);
    await worker();
    expect((await suggestion(d.id)).zuordnung?.tags.map((x) => x.name)).toEqual(["Langsam"]);
    expect((await asUser(owner)(`/api/tags/${slow!.id}`, json({ abgleichText: "x" }, "PATCH"))).status).toBe(200);
    expect(
      (await asUser(owner)(`/api/tags/${slow!.id}`, json({ abgleich: "regex", abgleichText: "(" }, "PATCH"))).status,
    ).toBe(400);
  });

  it("lernt aus eingeordneten Dokumenten und schlägt Korrespondent und Art mit Begründung vor", async () => {
    const utility = await create("/api/korrespondenten", { name: "Stadtwerke" });
    await create("/api/korrespondenten", { name: "Allianz" });
    for (let i = 0; i < 6; i++) {
      const s = await upload(
        `Stadtwerke Musterstadt Abschlag Strom Zählerstand Verbrauch Monat ${i}`,
        `strom-${i}.txt`,
      );
      await asUser(owner)(
        `/api/dokumente/${s.id}/einordnung`,
        json({ art: "beleg", entstanden: "2026-02-01", korrespondent: "Stadtwerke" }),
      );
      const a = await upload(`Allianz Versicherung Police Beitrag Haftpflicht Jahr ${i}`, `police-${i}.txt`);
      await asUser(owner)(
        `/api/dokumente/${a.id}/einordnung`,
        json({ art: "freiwillig", entstanden: "2026-02-01", freiwilligBis: "2036-12-31", korrespondent: "Allianz" }),
      );
    }
    await extractPendingContent(t, { ocr: false });
    const newDoc = await upload("Ihre Stadtwerke: neuer Abschlag für Strom", "neu.txt");
    await worker();
    expect((await suggestion(newDoc.id)).gelernt).toBeNull();

    expect(await klassifikatorLernen(t.db)).toEqual({ gelernt: true, beispiele: 12 });
    // Ohne Änderung lernt er nicht noch einmal
    expect((await klassifikatorLernen(t.db)).gelernt).toBe(false);
    const v = await suggestion(newDoc.id);
    expect(v.gelernt?.korrespondent).toMatchObject({ id: utility.id, name: "Stadtwerke", anzahl: 6 });
    expect(v.gelernt?.korrespondent?.woerter).toEqual(expect.arrayContaining(["stadtwerke"]));
    expect(v.gelernt?.art).toMatchObject({ wert: "beleg", anzahl: 6 });

    // Eine Zuordnungsregel geht vor: Der gelernte Vorschlag nennt dann keinen Korrespondenten mehr
    await asUser(owner)(
      `/api/korrespondenten/${utility.id}`,
      json({ abgleich: "irgendein_wort", abgleichText: "abschlag" }, "PATCH"),
    );
    await worker();
    const after = await suggestion(newDoc.id);
    expect(after.zuordnung?.korrespondent?.name).toBe("Stadtwerke");
    expect(after.gelernt?.korrespondent ?? null).toBeNull();
    expect(after.gelernt?.art?.wert).toBe("beleg");

    // Die Verfahrensdokumentation nennt die Regeln und den Stand des Gelernten
    const procedureDoc = JSON.stringify(await (await asUser(owner)("/api/verfahrensdoku")).json());
    expect(procedureDoc).toContain("Zuordnungsregel Korrespondent „Telekom“: irgendein Wort aus „telekom magenta“");
    expect(procedureDoc).toContain("Zuordnungsregel Dokumenttyp „Rechnung“: regulärer Ausdruck");
    expect(procedureDoc).toMatch(/Zuletzt gelernt am [0-9-]+ aus 12 Dokumenten/);
  });

  it("gelöschte Dokumente fließen nicht ins Modell, und ihre Vorschläge gehen mit der Löschung", async () => {
    await klassifikatorLernen(t.db, { immer: true });
    const two = [];
    for (const n of [1, 2]) {
      const d = await upload(`Zebrastreifen Werbung Prospekt ${n}`, `werbung-${n}.txt`);
      await asUser(owner)(`/api/dokumente/${d.id}/einordnung`, json({ art: "frei", entstanden: "2026-01-01" }));
      two.push(d.id);
    }
    await extractPendingContent(t, { ocr: false });
    await klassifikatorLernen(t.db);
    const model = async () => (await t.sql`select modell, beispiele from klassifikator`)[0];
    expect((await model())!.modell.wortschatz).toContain("zebrastreifen");

    const pending = await upload("Zebrastreifen im Eingang", "eingang.txt");
    await worker();
    expect(await t.sql`select 1 from zuordnung_vorschlaege where dokument_id = ${pending.id}`).toHaveLength(1);
    await asUser(owner)(`/api/dokumente/${pending.id}/einordnung`, json({ art: "frei", entstanden: "2026-01-01" }));

    for (const id of [...two, pending.id])
      expect((await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" })).status).toBe(201);
    // Mit der bestätigten Löschung ist das Modell weg, ebenso der Vorschlag der Regeln
    expect(await model()).toBeUndefined();
    expect(await t.sql`select 1 from zuordnung_vorschlaege where dokument_id = ${pending.id}`).toHaveLength(0);
    const r = await klassifikatorLernen(t.db);
    // 12 aus dem Training davor; die drei gelöschten zählen nicht
    expect(r).toEqual({ gelernt: true, beispiele: 12 });
    expect((await model())!.modell.wortschatz).not.toContain("zebrastreifen");
  });

  it("Postgres verwirft ein Modell aus Beispielen, die vor einer Löschung gelesen wurden", async () => {
    await t.sql`delete from klassifikator`;
    const [n] = await t.sql`select count(*)::int as n from loeschungen where bestaetigt_am is not null`;
    await t.sql`insert into klassifikator (modell, beispiele, stand, loeschungen) values ('{}', 1, 'x', ${n!.n - 1})`;
    expect(await t.sql`select 1 from klassifikator`).toHaveLength(0);
    await t.sql`insert into klassifikator (modell, beispiele, stand, loeschungen) values ('{}', 1, 'x', ${n!.n})`;
    expect(await t.sql`select 1 from klassifikator`).toHaveLength(1);
  });
});
