import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { countSharedLinks } from "./shared-links.ts";

describe.skipIf(!testDatabaseUrl)("Teilen per Link gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let auditor: string;
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const requestAs =
    (cookie: string) =>
    (path: string, init: RequestInit = {}) =>
      t.anfrage(path, init, cookie);
  const upload = async (content: string, name: string) => {
    const f = new FormData();
    f.append("datei", new File([content], name));
    return (await (await requestAs(owner)("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
  };
  const invite = async (body: object, email: string) => {
    const { pfad: path } = await (await requestAs(owner)("/api/einladungen", json(body))).json();
    return (await t.registrieren(email, "ein-langes-passwort", { "x-belegt-einladung": path.split("/").pop() })).cookie;
  };
  const createSharedLink = async (id: string, days: number) =>
    (await (await requestAs(owner)(`/api/dokumente/${id}/links`, json({ tage: days }))).json()) as {
      id: string;
      url: string;
      gueltigBis: string;
    };
  /** Ohne Cookie und ohne Origin, wie ein Browser, der den Link öffnet */
  const download = (url: string, init: RequestInit = {}) => t.app.request(url, init);
  const links = async (id: string) =>
    (await (await requestAs(owner)(`/api/dokumente/${id}/links`)).json()) as {
      id: string;
      abrufe: number;
      letzterAbruf: string | null;
    }[];

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await invite({ rolle: "steuerberatung" }, "kanzlei@example.org");
    auditor = await invite({ rolle: "pruefer", zeitraum: { von: "2000-01-01", bis: "2100-12-31" } }, "p@example.org");
  });
  afterAll(() => t?.aufraeumen());

  it("gibt das Original ohne Anmeldung als Download heraus und hält jeden Abruf fest", async () => {
    const d = await upload("Mietvertrag", "Mietvertrag (2026).pdf");
    const res = await requestAs(owner)(`/api/dokumente/${d.id}/links`, json({ tage: 7 }));
    expect(res.status).toBe(201);
    const link = await res.json();
    expect(link.url).toMatch(/^http:\/\/localhost:3000\/api\/geteilt\/[A-Za-z0-9_-]{43}$/);
    const days = (new Date(link.gueltigBis).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
    expect(await links(d.id)).toMatchObject([{ id: link.id, abrufe: 0, letzterAbruf: null }]);

    const file = await download(link.url);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("Mietvertrag");
    expect(file.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''Mietvertrag%20%282026%29.pdf");
    expect(file.headers.get("cache-control")).toBe("no-store");
    expect(file.headers.get("referrer-policy")).toBe("no-referrer");
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    // Nur der Kopf (Vorschau im Messenger): kein Abruf
    expect((await download(link.url, { method: "HEAD" })).status).toBe(200);
    expect((await download(link.url)).status).toBe(200);

    const [entry] = await links(d.id);
    expect(entry?.abrufe).toBe(2);
    expect(entry?.letzterAbruf).not.toBeNull();
    // Abrufe nur mit Zeitpunkt, ohne Angaben zur Person; im Protokoll steht der Link als Akteur
    expect(Object.keys((await t.sql`select * from freigabe_abrufe limit 1`)[0]!).sort()).toEqual([
      "abgerufen_am",
      "freigabe_id",
      "id",
    ]);
    const log = await t.sql`select actor from audit_log where table_name = 'freigabe_abrufe'`;
    expect(log.map((z) => z.actor)).toEqual([`link:${link.id}`, `link:${link.id}`]);
  });

  it("speichert den Link nirgends im Klartext und lässt Freigabe, Abrufe und Widerruf nicht ändern", async () => {
    const d = await upload("geheim", "a.pdf");
    const link = await createSharedLink(d.id, 1);
    const token = link.url.split("/").pop()!;
    await download(link.url);
    const [f] = await t.sql`select * from freigaben where id = ${link.id}`;
    expect(f!.zweck).toBe("teilen");
    expect(JSON.stringify(f)).not.toContain(token);
    const log =
      await t.sql`select coalesce(new_value::text, '') || coalesce(old_value::text, '') as daten from audit_log`;
    expect(log.some((z) => String(z.daten).includes(token))).toBe(false);
    expect(log.length).toBeGreaterThan(0);

    await expect(
      t.sql`update freigaben set gueltig_bis = now() + interval '1 year' where id = ${link.id}`,
    ).rejects.toThrow();
    await expect(t.sql`delete from freigabe_abrufe`).rejects.toThrow();
    await expect(t.sql`update freigabe_abrufe set abgerufen_am = now()`).rejects.toThrow();
    // Länger als 30 Tage lässt Postgres nicht zu, auch nicht an der App vorbei
    await expect(
      t.sql`insert into freigaben (dokument_id, token_hash, erstellt_von, gueltig_bis, zweck)
            values (${d.id}, 'x', 'test', now() + interval '60 days', 'teilen')`,
    ).rejects.toThrow(/freigaben_teilen_dauer/);
  });

  it("nimmt nur 1, 7 oder 30 Tage an", async () => {
    const d = await upload("x", "b.pdf");
    for (const days of [1, 30])
      expect((await requestAs(owner)(`/api/dokumente/${d.id}/links`, json({ tage: days }))).status).toBe(201);
    for (const body of [{ tage: 2 }, { tage: 31 }, { tage: "7" }, {}])
      expect((await requestAs(owner)(`/api/dokumente/${d.id}/links`, json(body))).status).toBe(400);
  });

  it("antwortet nach Ablauf mit 404 und zeigt den Link nicht mehr", async () => {
    const d = await upload("alt", "c.pdf");
    const before = Date.now;
    Date.now = () => before() - 2 * 86_400_000;
    const expired = await createSharedLink(d.id, 1);
    Date.now = before;
    const active = await createSharedLink(d.id, 1);
    expect((await download(expired.url)).status).toBe(404);
    expect((await links(d.id)).map((l) => l.id)).toEqual([active.id]);
    // Auch an der App vorbei nimmt Postgres keinen Abruf eines abgelaufenen Links an
    await expect(t.sql`insert into freigabe_abrufe (freigabe_id) values (${expired.id})`).rejects.toThrow(/abgelaufen/);
  });

  it("widerruft einen Link: danach 404, ein zweites Mal nicht, und der Widerruf steht im Protokoll", async () => {
    const d = await upload("w", "d.pdf");
    const other = await upload("v", "e.pdf");
    const link = await createSharedLink(d.id, 30);
    // Nur über sein eigenes Dokument
    expect(
      (await requestAs(owner)(`/api/dokumente/${other.id}/links/${link.id}/widerrufen`, { method: "POST" })).status,
    ).toBe(404);
    expect(
      (await requestAs(owner)(`/api/dokumente/${d.id}/links/${link.id}/widerrufen`, { method: "POST" })).status,
    ).toBe(200);
    expect((await download(link.url)).status).toBe(404);
    expect(await links(d.id)).toEqual([]);
    expect(
      (await requestAs(owner)(`/api/dokumente/${d.id}/links/${link.id}/widerrufen`, { method: "POST" })).status,
    ).toBe(404);
    const log = await t.sql`select actor from audit_log where table_name = 'freigabe_widerrufe'`;
    expect(log.map((z) => z.actor)).toEqual(["nutzer:anna@example.org"]);
    await expect(t.sql`delete from freigabe_widerrufe`).rejects.toThrow();
    await expect(t.sql`insert into freigabe_abrufe (freigabe_id) values (${link.id})`).rejects.toThrow(/widerrufen/);
  });

  it("antwortet nach der Löschung des Dokuments mit 410", async () => {
    const d = await upload("weg", "f.pdf");
    const link = await createSharedLink(d.id, 7);
    const before = await countSharedLinks(t.db);
    await requestAs(owner)(`/api/dokumente/${d.id}/einordnung`, json({ art: "frei", entstanden: "2026-01-02" }));
    expect((await requestAs(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).status).toBe(201);
    expect((await download(link.url)).status).toBe(410);
    // Die Verfahrensdokumentation zählt den Link nicht mehr als gültig, und die Liste zeigt ihn nicht mehr
    expect(await countSharedLinks(t.db)).toEqual({ jemals: before.jemals, aktiv: before.aktiv - 1 });
    expect(await links(d.id)).toEqual([]);
    expect((await requestAs(owner)(`/api/dokumente/${d.id}/links`, json({ tage: 1 }))).status).toBe(410);
  });

  it("lässt nur den Inhaber teilen, nicht Steuerberatung, Prüfer oder ein API-Token", async () => {
    const d = await upload("rolle", "g.pdf");
    for (const cookie of [taxAdvisor, auditor]) {
      expect((await requestAs(cookie)(`/api/dokumente/${d.id}/links`, json({ tage: 1 }))).status).toBe(403);
      expect((await requestAs(cookie)(`/api/dokumente/${d.id}/links`)).status).toBe(403);
    }
    const link = await createSharedLink(d.id, 1);
    expect(
      (await requestAs(taxAdvisor)(`/api/dokumente/${d.id}/links/${link.id}/widerrufen`, { method: "POST" })).status,
    ).toBe(403);
    const { klartext: plainToken } = await (
      await requestAs(owner)("/api/tokens", json({ name: "Skript", recht: "schreiben" }))
    ).json();
    const tokenHeaders = { authorization: `Bearer ${plainToken}`, "content-type": "application/json" };
    expect(
      (
        await t.app.request(`http://localhost:3000/api/dokumente/${d.id}/links`, {
          method: "POST",
          headers: tokenHeaders,
          body: JSON.stringify({ tage: 1 }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await t.app.request(`http://localhost:3000/api/dokumente/${d.id}/links`, { headers: tokenHeaders })).status,
    ).toBe(403);
  });

  it("trennt geteilte Links von „Öffnen mit …“", async () => {
    const withApp = await testApp({ oeffnenMit: { name: "Office", url: "https://office.example/?datei={url}" } });
    try {
      const cookie = (await withApp.registrieren("b@example.org")).cookie;
      const f = new FormData();
      f.append("datei", new File(["x"], "x.docx"));
      const d = await (await withApp.anfrage("/api/dokumente", { method: "POST", body: f }, cookie)).json();
      const openWith = await (
        await withApp.anfrage(`/api/dokumente/${d.id}/freigabe`, { method: "POST" }, cookie)
      ).json();
      const openWithToken = new URL(new URL(openWith.url).searchParams.get("datei")!).pathname.split("/").pop();
      const shared = await (await withApp.anfrage(`/api/dokumente/${d.id}/links`, json({ tage: 1 }), cookie)).json();
      const sharedToken = shared.url.split("/").pop();
      expect((await withApp.app.request(`http://localhost:3000/api/geteilt/${openWithToken}`)).status).toBe(404);
      expect((await withApp.app.request(`http://localhost:3000/api/freigabe/${sharedToken}`)).status).toBe(404);
      expect((await withApp.app.request(`http://localhost:3000/api/freigabe/${openWithToken}`)).status).toBe(200);
      // „Öffnen mit …“ erscheint nicht in der Liste und lässt sich nicht widerrufen oder als Abruf zählen
      const [o] = await withApp.sql`select id from freigaben where zweck = 'oeffnen'`;
      expect((await (await withApp.anfrage(`/api/dokumente/${d.id}/links`, {}, cookie)).json()).length).toBe(1);
      await expect(withApp.sql`insert into freigabe_abrufe (freigabe_id) values (${o!.id})`).rejects.toThrow(
        /geteilter Link/,
      );
    } finally {
      await withApp.aufraeumen();
    }
  });
});
