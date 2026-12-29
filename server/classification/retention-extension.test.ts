import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectNotifications } from "../notifications/occasions.ts";
import { NotificationOccasionsSchema } from "../notifications/settings.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";

/*
 * Erwartete Werte von Hand nach § 147 Abs. 3 und 4 AO: Ein Buchungsbeleg von 2023 endet am 31.12.2031 (2023 + 8),
 * einer von 2012 am 31.12.2020, einer von 2026 am 31.12.2034. Das Beispiel (Darlehensvertrag vom 09.06.2023,
 * aufbewahren bis 31.12.2041) stammt aus dem Wunsch, der die Verlängerung angestoßen hat.
 */
describe.skipIf(!testDatenbankUrl)("Verlängerte Aufbewahrung gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let nummer = 0;
  const asUser =
    (cookie: string) =>
    (pfad: string, init: RequestInit = {}) =>
      t.anfrage(pfad, init, cookie);
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  async function createDocument(art?: string, entstanden = "2023-06-09"): Promise<string> {
    const form = new FormData();
    const name = `verlaengerung-${++nummer}`;
    form.append("datei", new File([new TextEncoder().encode(name)], `${name}.pdf`));
    const d = await (await asUser(owner)("/api/dokumente", { method: "POST", body: form })).json();
    if (art) await asUser(owner)(`/api/dokumente/${d.id}/einordnung`, json({ art, entstanden }));
    return d.id;
  }
  const extend = (id: string, eingabe: unknown, cookie = owner) =>
    asUser(cookie)(`/api/dokumente/${id}/verlaengerung`, json(eingabe));
  const laden = async (id: string) => (await asUser(owner)(`/api/dokumente/${id}`)).json();
  const deletable = async () =>
    (await (await asUser(owner)("/api/dokumente?gruppe=loeschbar")).json()).map((x: { id: string }) => x.id);

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const { pfad } = await (await asUser(owner)("/api/einladungen", json({ rolle: "steuerberatung" }))).json();
    taxAdvisor = (
      await t.registrieren("kanzlei@example.org", "ein-langes-passwort", {
        "x-belegt-einladung": pfad.split("/").pop(),
      })
    ).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("verlängert einen Darlehensvertrag von 2023 bis Ende 2041; Entstehung und gesetzliche Frist bleiben", async () => {
    const id = await createDocument("beleg", "2023-06-09");
    const res = await extend(id, { art: "bis", bis: "2041-12-31" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ bis: "2041-12-31", unbefristet: false });
    const d = await laden(id);
    expect(d.einordnung).toMatchObject({ art: "beleg", entstanden: "2023-06-09", fristBis: "2031-12-31" });
    expect(d.verlaengerung).toMatchObject({ bis: "2041-12-31", unbefristet: false });

    const { ereignisse } = await (await asUser(owner)(`/api/dokumente/${id}/verlauf`)).json();
    expect(ereignisse).toContainEqual(
      expect.objectContaining({ tabelle: "verlaengerungen", akteur: "nutzer:anna@example.org", detail: "2041-12-31" }),
    );
  });

  it("verlängert nur: Ein Tag bis zum Fristende wird abgelehnt, auch direkt in der Datenbank", async () => {
    const id = await createDocument("beleg", "2023-06-09");
    for (const bis of ["2031-12-31", "2030-01-01", "2023-06-09"]) {
      const res = await extend(id, { art: "bis", bis });
      expect(res.status).toBe(409);
      expect((await res.json()).fehler).toMatch(/nach dem Fristende am 2031-12-31/);
    }
    await expect(t.sql`insert into verlaengerungen (dokument_id, bis) values (${id}, '2031-12-31')`).rejects.toThrow(
      /nach dem Fristende/,
    );
    expect((await extend(id, { art: "bis", bis: "2032-01-01" })).status).toBe(201);
    expect((await laden(id)).verlaengerung).toMatchObject({ bis: "2032-01-01" });
  });

  it("löscht erst nach der Verlängerung: Antrag und Bestätigung scheitern vorher, auch direkt in der Datenbank", async () => {
    // Gesetzliche Frist seit dem 31.12.2020 abgelaufen
    const id = await createDocument("beleg", "2012-05-10");
    expect(await deletable()).toContain(id);
    expect((await extend(id, { art: "bis", bis: "2099-12-31" })).status).toBe(201);
    expect(await deletable()).not.toContain(id);

    const antrag = await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" });
    expect(antrag.status).toBe(409);
    expect((await antrag.json()).fehler).toMatch(/verlängert bis 2099-12-31/);
    await expect(t.sql`insert into loeschungen (dokument_id, beantragt_von) values (${id}, 'x')`).rejects.toThrow(
      /verlängert bis 2099-12-31/,
    );

    expect((await extend(id, { art: "unbefristet" })).status).toBe(201);
    expect((await laden(id)).verlaengerung).toMatchObject({ bis: null, unbefristet: true });
    const weiter = await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" });
    expect(weiter.status).toBe(409);
    expect((await weiter.json()).fehler).toMatch(/bis auf Weiteres/);
    expect(await deletable()).not.toContain(id);

    // Nach Vertragsende ein Datum in der Vergangenheit, aber nach der gesetzlichen Frist: Jetzt darf gelöscht werden
    expect((await extend(id, { art: "bis", bis: "2021-06-30" })).status).toBe(201);
    expect(await deletable()).toContain(id);
    expect((await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" })).status).toBe(201);
  });

  it("hält auch einen schon gestellten Antrag auf: Die zweite Person kann nach der Verlängerung nicht bestätigen", async () => {
    const id = await createDocument("beleg", "2012-05-10");
    const antrag = await (await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" })).json();
    expect((await extend(id, { art: "unbefristet" })).status).toBe(201);
    const zweite = await asUser(taxAdvisor)(`/api/loeschungen/${antrag.id}/bestaetigen`, { method: "POST" });
    expect(zweite.status).toBe(409);
    expect((await zweite.json()).fehler).toMatch(/bis auf Weiteres/);
    expect((await asUser(owner)(`/api/dokumente/${id}/datei`)).status).toBe(200);

    expect((await extend(id, { art: "keine" })).status).toBe(201);
    expect((await laden(id)).verlaengerung).toBeNull();
    expect((await asUser(taxAdvisor)(`/api/loeschungen/${antrag.id}/bestaetigen`, { method: "POST" })).status).toBe(
      200,
    );
    // Nach der Löschung gibt es nichts mehr zu verlängern
    const danach = await extend(id, { art: "unbefristet" });
    expect(danach.status).toBe(409);
    expect(await danach.json()).toEqual({ fehler: "Das Dokument ist gelöscht" });
  });

  it("verkürzt nie: Aufheben lässt die gesetzliche Frist stehen", async () => {
    const id = await createDocument("beleg", "2026-03-01");
    await extend(id, { art: "unbefristet" });
    expect((await extend(id, { art: "keine" })).status).toBe(201);
    const antrag = await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" });
    expect(antrag.status).toBe(409);
    expect((await antrag.json()).fehler).toMatch(/Frist läuft noch bis 2034-12-31/);
  });

  it("bleibt bei einer neuen Einordnung bestehen, auch wenn diese frei ist", async () => {
    const id = await createDocument("beleg", "2012-05-10");
    await extend(id, { art: "unbefristet" });
    await asUser(owner)(`/api/dokumente/${id}/einordnung`, json({ art: "frei", entstanden: "2012-05-10" }));
    expect((await laden(id)).verlaengerung).toMatchObject({ unbefristet: true });
    const antrag = await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" });
    expect(antrag.status).toBe(409);
    expect((await antrag.json()).fehler).toMatch(/bis auf Weiteres/);
    expect(await deletable()).not.toContain(id);
  });

  it("ist versiegelt: Jede Änderung ist eine neue Zeile, es gilt die neueste, auch in derselben Transaktion", async () => {
    const id = await createDocument("beleg", "2023-06-09");
    await extend(id, { art: "bis", bis: "2041-12-31" });
    await expect(t.sql`update verlaengerungen set bis = '2032-01-01' where dokument_id = ${id}`).rejects.toThrow();
    await expect(t.sql`delete from verlaengerungen where dokument_id = ${id}`).rejects.toThrow();
    await t.sql.begin(async (tx) => {
      await tx`insert into verlaengerungen (dokument_id, unbefristet) values (${id}, true)`;
      await tx`insert into verlaengerungen (dokument_id, bis) values (${id}, '2035-12-31')`;
    });
    const [zeile] = await t.sql`select belegt_verlaengert_bis(${id})::text as bis`;
    expect(zeile?.bis).toBe("2035-12-31");
    // Ein mitgegebener Zeitpunkt in der Zukunft macht eine Zeile nicht zur neuesten auf Dauer
    await t.sql`insert into verlaengerungen (dokument_id, unbefristet, erstellt_am) values (${id}, true, '2999-01-01')`;
    await t.sql`insert into verlaengerungen (dokument_id, bis) values (${id}, '2036-12-31')`;
    expect((await laden(id)).verlaengerung).toMatchObject({ bis: "2036-12-31", unbefristet: false });
    await expect(
      t.sql`insert into verlaengerungen (dokument_id, bis, unbefristet) values (${id}, '2040-01-01', true)`,
    ).rejects.toThrow(/verlaengerungen_eins/);
  });

  it("zählt ein verlängertes Dokument nicht als löschbar", async () => {
    const zahl = async () => (await (await asUser(owner)("/api/fristen/uebersicht")).json()).loeschbar;
    const id = await createDocument("beleg", "2012-05-10");
    const vorher = await zahl();
    await extend(id, { art: "bis", bis: "2099-12-31" });
    expect(await zahl()).toBe(vorher - 1);
  });

  it("nennt auf der Startseite das verlängerte Ende statt des Fristendes", async () => {
    const tag = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    const plusTage = (n: number) =>
      new Date(Date.parse(`${tag}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const id = await createDocument();
    await asUser(owner)(
      `/api/dokumente/${id}/einordnung`,
      json({ art: "freiwillig", entstanden: "2024-03-01", freiwilligBis: plusTage(30) }),
    );
    const faellig = async () =>
      (await (await asUser(owner)("/api/start")).json()).fristen.naechste.filter((f: { id: string }) => f.id === id);
    expect(await faellig()).toEqual([expect.objectContaining({ fristBis: plusTage(30) })]);
    await extend(id, { art: "bis", bis: plusTage(200) });
    expect(await faellig()).toEqual([]);
    await extend(id, { art: "unbefristet" });
    expect(await faellig()).toEqual([]);
    await extend(id, { art: "bis", bis: plusTage(60) });
    expect(await faellig()).toEqual([expect.objectContaining({ fristBis: plusTage(60) })]);
    await extend(id, { art: "keine" });
    expect(await faellig()).toEqual([expect.objectContaining({ fristBis: plusTage(30) })]);
  });

  it("lehnt ab, was keine Frist hat, was es nicht gibt und wer nicht darf", async () => {
    const offen = await createDocument();
    const ohne = await extend(offen, { art: "unbefristet" });
    expect(ohne.status).toBe(409);
    expect((await ohne.json()).fehler).toMatch(/nicht eingeordnet/);

    const frei = await createDocument("frei");
    const freiRes = await extend(frei, { art: "bis", bis: "2041-12-31" });
    expect(freiRes.status).toBe(409);
    expect((await freiRes.json()).fehler).toMatch(/Frei Abgelegtes/);

    const id = await createDocument("beleg");
    for (const eingabe of [
      { art: "bis" },
      { art: "bis", bis: "2041-02-30" },
      { art: "bis", bis: "0000-01-01" },
      { art: "bis", bis: "31.12.2041" },
      { art: "immer" },
      {},
    ])
      expect((await extend(id, eingabe)).status).toBe(400);
    expect((await extend(id, { art: "unbefristet" }, taxAdvisor)).status).toBe(403);
    expect((await extend("00000000-0000-4000-8000-000000000000", { art: "unbefristet" })).status).toBe(404);
    expect((await laden(id)).verlaengerung).toBeNull();
  });
  /** Heute und andere Tage in Deutschland (JJJJ-MM-TT), unabhängig von der Zeitzone des Rechners */
  const berlin = (versatz = 0) => {
    const tag = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    return new Date(Date.parse(`${tag}T00:00:00Z`) + versatz * 86_400_000).toISOString().slice(0, 10);
  };

  it("gilt bis einschließlich zum letzten Tag in Deutschland, auch bei anderer Zeitzone der Sitzung", async () => {
    // Gesetzliche Frist seit dem 31.12.2020 abgelaufen; „mindestens bis heute“ hält heute noch fest
    const id = await createDocument("beleg", "2012-05-10");
    expect((await extend(id, { art: "bis", bis: berlin(0) })).status).toBe(201);
    expect(await deletable()).not.toContain(id);
    const antrag = await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" });
    expect(antrag.status).toBe(409);
    expect((await antrag.json()).fehler).toMatch(`verlängert bis ${berlin(0)}`);
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"])
      await expect(
        t.sql.begin(async (tx) => {
          await tx.unsafe(`set local time zone '${zone}'`);
          await tx`insert into loeschungen (dokument_id, beantragt_von) values (${id}, 'x')`;
        }),
      ).rejects.toThrow(/verlängert bis/);
    // Endete die Verlängerung gestern, darf heute gelöscht werden
    expect((await extend(id, { art: "bis", bis: berlin(-1) })).status).toBe(201);
    expect(await deletable()).toContain(id);
    expect((await asUser(owner)(`/api/dokumente/${id}/loeschung`, { method: "POST" })).status).toBe(201);
  });

  it("zählt auf der Startseite und in der Benachrichtigung das verlängerte Ende", async () => {
    const anzahl = async () => (await (await asUser(owner)("/api/start")).json()).fristen.anzahl as number;
    const occasions = NotificationOccasionsSchema.parse({});
    for (const a of Object.values(occasions)) a.an = false;
    occasions.fristen.an = true;
    const gemeldet = async () => {
      const [m] = await collectNotifications(t.db, occasions, { now: new Date(), today: berlin(0) });
      return Number(m?.subject.match(/(\d+) Frist/)?.[1] ?? 0);
    };
    const id = await createDocument();
    await asUser(owner)(
      `/api/dokumente/${id}/einordnung`,
      json({ art: "freiwillig", entstanden: "2024-03-01", freiwilligBis: berlin(20) }),
    );
    const [start, mail] = [await anzahl(), await gemeldet()];
    // Verlängert über 90 Tage hinaus: Die Frist endet weder bald noch in den nächsten 30 Tagen
    await extend(id, { art: "bis", bis: berlin(200) });
    expect(await anzahl()).toBe(start - 1);
    expect(await gemeldet()).toBe(mail - 1);
    // Verlängert auf in 60 Tagen: bald auf der Startseite, aber nicht in der Mail über die nächsten 30 Tage
    await extend(id, { art: "bis", bis: berlin(60) });
    expect(await anzahl()).toBe(start);
    expect(await gemeldet()).toBe(mail - 1);
  });
});
