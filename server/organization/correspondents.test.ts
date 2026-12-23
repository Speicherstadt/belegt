import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";

const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe.skipIf(!testDatenbankUrl)("Korrespondenten als Liste gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let auditor: string;
  const asUser =
    (cookie: string) =>
    (invitationPath: string, init: RequestInit = {}) =>
      t.anfrage(invitationPath, init, cookie);
  const upload = async (content: string, name: string) => {
    const f = new FormData();
    f.append("datei", new File([content], name));
    return (await (await asUser(owner)("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
  };
  const invite = async (body: object, email: string) => {
    const { pfad: invitationPath } = await (await asUser(owner)("/api/einladungen", json(body))).json();
    return (
      await t.registrieren(email, "ein-langes-passwort", { "x-belegt-einladung": invitationPath.split("/").pop() })
    ).cookie;
  };
  const classify = async (id: string, correspondent: string, documentDate = "2026-03-01") => {
    const res = await asUser(owner)(
      `/api/dokumente/${id}/einordnung`,
      json({ art: "beleg", entstanden: documentDate, korrespondent: correspondent }),
    );
    expect(res.status).toBe(201);
  };
  const correspondents = async (cookie = owner) =>
    (await (await asUser(cookie)("/api/korrespondenten")).json()) as { id: string; name: string; anzahl: number }[];
  const find = async (name: string) => (await correspondents()).find((k) => k.name === name)!;
  const listDocuments = async (query: string, cookie = owner) =>
    (
      (await (await asUser(cookie)(`/api/dokumente?${query}`)).json()) as {
        dateiname: string;
        korrespondent: { name: string } | null;
      }[]
    ).map((d) => `${d.dateiname}:${d.korrespondent?.name ?? "–"}`);
  const seals = () =>
    t.sql<{ row_id: string; digest: string }[]>`
      select row_id, digest from seals where table_name = 'einordnungen' order by row_id`;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await invite({ rolle: "steuerberatung" }, "kanzlei@example.org");
    auditor = await invite({ rolle: "pruefer", zeitraum: { von: "2025-01-01", bis: "2025-12-31" } }, "p@example.org");
  });
  afterAll(() => t?.aufraeumen());

  it("Einordnen legt den Korrespondenten in der Liste an und erkennt Schreibweisen ohne Groß- und Kleinschreibung", async () => {
    const a = await upload("a", "strom-a.pdf");
    const b = await upload("b", "strom-b.pdf");
    await classify(a.id, "Stadtwerke Musterstadt");
    await classify(b.id, "  stadtwerke musterstadt ");
    const k = await find("Stadtwerke Musterstadt");
    expect(k.anzahl).toBe(2);
    expect((await correspondents()).filter((x) => /stadtwerke/i.test(x.name))).toHaveLength(1);
    // Die Einordnung hält den Namen der Liste fest, wie er beim Einordnen hieß
    const [e] = await t.sql`select korrespondent from einordnungen where dokument_id = ${b.id}`;
    expect(e!.korrespondent).toBe("Stadtwerke Musterstadt");
    expect((await (await asUser(owner)(`/api/dokumente/${b.id}`)).json()).korrespondent).toEqual({
      id: k.id,
      name: "Stadtwerke Musterstadt",
    });
  });

  it("legt an, lehnt doppelte Namen und ungültige reguläre Ausdrücke ab; nur der Inhaber verwaltet", async () => {
    const res = await asUser(owner)(
      "/api/korrespondenten",
      json({ name: "Telekom", abgleich: "irgendein_wort", abgleichText: "telekom magenta" }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "Telekom", abgleich: "irgendein_wort", grossKleinEgal: true });
    expect((await asUser(owner)("/api/korrespondenten", json({ name: "TELEKOM" }))).status).toBe(409);
    expect(
      (await asUser(owner)("/api/korrespondenten", json({ name: "X", abgleich: "regex", abgleichText: "(a" }))).status,
    ).toBe(400);
    expect((await asUser(owner)("/api/korrespondenten", json({ name: "Y", abgleich: "regex" }))).status).toBe(400);
    expect((await asUser(owner)("/api/korrespondenten", json({ name: "Z", abgleich: "magisch" }))).status).toBe(400);
    // Unscharf vergleicht jedes Stück des Texts mit dem ganzen Muster; ein langes Muster wäre zu teuer
    const fuzzy = (matchingText: string) =>
      json({ name: "Unscharf", abgleich: "unscharf", abgleichText: matchingText });
    expect((await asUser(owner)("/api/korrespondenten", fuzzy("a".repeat(101)))).status).toBe(400);
    expect((await asUser(owner)("/api/tags", fuzzy("a".repeat(101)))).status).toBe(400);
    for (const cookie of [taxAdvisor, auditor])
      expect((await asUser(cookie)("/api/korrespondenten", json({ name: "Fremd" }))).status).toBe(403);
    const [entry] = await t.sql`select actor from audit_log where table_name = 'korrespondenten'
                                   and new_value ->> 'name' = 'Telekom'`;
    expect(entry!.actor).toBe("nutzer:anna@example.org");
  });

  it("Umbenennen ändert die Anzeige, nicht die versiegelte Einordnung und nicht den Verlauf", async () => {
    const d = await upload("c", "gas.pdf");
    await classify(d.id, "Gaswerk Alt");
    const before = await seals();
    const k = await find("Gaswerk Alt");
    const res = await asUser(owner)(`/api/korrespondenten/${k.id}`, json({ name: "Gaswerk Neu" }, "PATCH"));
    expect(res.status).toBe(200);
    expect((await (await asUser(owner)(`/api/dokumente/${d.id}`)).json()).korrespondent.name).toBe("Gaswerk Neu");
    expect(await listDocuments("suche=Gaswerk")).toEqual(["gas.pdf:Gaswerk Neu"]);
    expect(await listDocuments('suche="Gaswerk Neu"')).toEqual(["gas.pdf:Gaswerk Neu"]);
    const [e] = await t.sql`select korrespondent from einordnungen where dokument_id = ${d.id}`;
    expect(e!.korrespondent).toBe("Gaswerk Alt");
    expect(await seals()).toEqual(before);
    const history = (await (await asUser(owner)(`/api/dokumente/${d.id}/verlauf`)).json()) as {
      ereignisse: { tabelle: string; detail: string | null }[];
    };
    expect(history.ereignisse.find((x) => x.tabelle === "einordnungen")!.detail).toBe("Gaswerk Alt");
    expect(history.ereignisse.find((x) => x.tabelle === "dokument_korrespondenten")!.detail).toBe("Gaswerk Neu");
    expect(await (await asUser(owner)("/api/pruefung")).json()).toMatchObject({ ok: true, befunde: [] });
  });

  it("führt zwei Schreibweisen zusammen: Dokumente, Regeln und Workflows nennen danach die verbleibende", async () => {
    const x = await upload("x", "vers-1.pdf");
    const y = await upload("y", "vers-2.pdf");
    await classify(x.id, "Allianz");
    await classify(y.id, "Allianz Versicherung AG");
    const oldCorrespondent = await find("Allianz Versicherung AG");
    const target = await find("Allianz");
    const rule = await (
      await asUser(owner)(
        "/api/regeln",
        json({ name: "Allianz", wenn: { domain: "allianz.de" }, ordnung: { korrespondent: oldCorrespondent.id } }),
      )
    ).json();
    expect(rule.ordnung).toMatchObject({ korrespondent: oldCorrespondent.id });
    const wf = await asUser(owner)(
      "/api/workflows",
      json({
        name: "Versicherung",
        ausloeser: "eingang",
        bedingungen: { korrespondent: oldCorrespondent.id },
        aktionen: [{ art: "korrespondent", korrespondent: oldCorrespondent.id }],
      }),
    );
    expect(wf.status).toBe(201);
    const before = await seals();

    expect(
      (
        await asUser(owner)(
          `/api/korrespondenten/${oldCorrespondent.id}/zusammenfuehren`,
          json({ ziel: oldCorrespondent.id }),
        )
      ).status,
    ).toBe(409);
    const res = await asUser(owner)(
      `/api/korrespondenten/${oldCorrespondent.id}/zusammenfuehren`,
      json({ ziel: target.id }),
    );
    expect(res.status).toBe(200);
    expect(await listDocuments("suche=vers")).toEqual(["vers-2.pdf:Allianz", "vers-1.pdf:Allianz"]);
    expect((await correspondents()).map((k) => k.name)).not.toContain("Allianz Versicherung AG");
    expect((await find("Allianz")).anzahl).toBe(2);
    // Die versiegelte Einordnung behält den Text von damals
    const [e] = await t.sql`select korrespondent from einordnungen where dokument_id = ${y.id}`;
    expect(e!.korrespondent).toBe("Allianz Versicherung AG");
    expect(await seals()).toEqual(before);
    const [r] = await t.sql`select ordnung from regeln where id = ${rule.id}`;
    expect(r!.ordnung.korrespondent).toBe(target.id);
    const [w] = await t.sql`select bedingungen, aktionen from workflows where name = 'Versicherung'`;
    expect(w!.bedingungen.korrespondent).toBe(target.id);
    expect(w!.aktionen[0].korrespondent).toBe(target.id);
    const entries = await t.sql`select action, actor from audit_log
                                   where table_name = 'dokument_korrespondenten' and action = 'UPDATE'`;
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(await (await asUser(owner)("/api/pruefung")).json()).toMatchObject({ ok: true, befunde: [] });
  });

  it("löscht nur ohne Verwendung; Zuordnungen gelöschter Dokumente stehen dem nicht im Weg", async () => {
    const unused = await (await asUser(owner)("/api/korrespondenten", json({ name: "Niemand" }))).json();
    expect((await asUser(owner)(`/api/korrespondenten/${unused.id}`, { method: "DELETE" })).status).toBe(200);
    const inUse = await find("Stadtwerke Musterstadt");
    const denied = await asUser(owner)(`/api/korrespondenten/${inUse.id}`, { method: "DELETE" });
    expect(denied.status).toBe(409);
    expect((await denied.json()).fehler).toMatch(/zusammenführen/);

    const d = await upload("w", "werbung.txt");
    await asUser(owner)(
      `/api/dokumente/${d.id}/einordnung`,
      json({ art: "frei", entstanden: "2026-01-01", korrespondent: "Werbung GmbH" }),
    );
    const w = await find("Werbung GmbH");
    expect((await asUser(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).status).toBe(201);
    // Nach der Löschung kein neuer Korrespondent
    expect((await asUser(owner)(`/api/dokumente/${d.id}/ordnung`, json({ korrespondent: inUse.id }))).status).toBe(409);
    expect((await find("Werbung GmbH")).anzahl).toBe(0);
    expect((await asUser(owner)(`/api/korrespondenten/${w.id}`, { method: "DELETE" })).status).toBe(200);
    const [e] = await t.sql`select korrespondent from einordnungen where dokument_id = ${d.id}`;
    expect(e!.korrespondent).toBe("Werbung GmbH");
  });

  it("filtert das Archiv nach Korrespondent und ohne; ändert ihn einzeln und in der Sammelbearbeitung", async () => {
    const k = await find("Stadtwerke Musterstadt");
    expect(await listDocuments(`korrespondent=${k.id}`)).toEqual([
      "strom-b.pdf:Stadtwerke Musterstadt",
      "strom-a.pdf:Stadtwerke Musterstadt",
    ]);
    const free = await upload("f", "ohne.pdf");
    expect(await listDocuments("korrespondent=ohne")).toContain("ohne.pdf:–");
    expect((await asUser(owner)("/api/dokumente?korrespondent=kaputt")).status).toBe(400);

    const tel = await find("Telekom");
    const r = await asUser(owner)(`/api/dokumente/${free.id}/ordnung`, json({ korrespondent: tel.id }));
    expect((await r.json()).korrespondent).toEqual({ id: tel.id, name: "Telekom" });
    const sammel = await asUser(owner)(
      "/api/dokumente/sammeln",
      json({ ids: [free.id], korrespondent: k.id, tagsHinzu: [], tagsWeg: [], felder: [] }),
    );
    expect(sammel.status).toBe(200);
    expect(await listDocuments(`korrespondent=${k.id}`)).toContain("ohne.pdf:Stadtwerke Musterstadt");
    await asUser(owner)(`/api/dokumente/${free.id}/ordnung`, json({ korrespondent: null }));
    expect(await listDocuments("korrespondent=ohne")).toContain("ohne.pdf:–");
    const unbekannt = await asUser(owner)(
      `/api/dokumente/${free.id}/ordnung`,
      json({ korrespondent: "00000000-0000-4000-8000-000000000000" }),
    );
    expect(unbekannt.status).toBe(409);
  });

  it("Prüfer sieht nur Korrespondenten mit Dokumenten seines Zeitraums, gezählt nur diese", async () => {
    const oldCorrespondent = await upload("p", "2025.pdf");
    await classify(oldCorrespondent.id, "Stadtwerke Musterstadt", "2025-06-01");
    const sicht = await correspondents(auditor);
    expect(sicht).toEqual([expect.objectContaining({ name: "Stadtwerke Musterstadt", anzahl: 1 })]);
    expect(await listDocuments("suche=Stadtwerke", auditor)).toEqual(["2025.pdf:Stadtwerke Musterstadt"]);
    expect((await correspondents(taxAdvisor)).length).toBeGreaterThan(1);
  });
});
