import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { heute } from "../http/common.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import type { Start } from "./start.ts";

const addDays = (day: string, days: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!testDatenbankUrl)("Startseite gegen Postgres", { timeout: 30_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let auditor: string;
  const send = (cookie: string, method: string, path: string, body?: unknown) =>
    t.anfrage(
      path,
      body === undefined
        ? { method: method }
        : { method: method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const start = async (cookie: string) => (await (await send(cookie, "GET", "/api/start")).json()) as Start;
  const upload = async (name: string) => {
    const f = new FormData();
    f.append("datei", new File([new TextEncoder().encode(`Inhalt ${name}`)], name));
    return (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, owner)).json()) as {
      id: string;
    };
  };
  const classify = (id: string, input: Record<string, unknown>) =>
    send(owner, "POST", `/api/dokumente/${id}/einordnung`, input);

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await zugangAnlegen(t, owner, "stb@example.org", { rolle: "steuerberatung" });
    auditor = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
    });
  });
  afterAll(() => t?.aufraeumen());

  it("zählt Eingang, gesamt, dieses Jahr, Fristen, Anträge, Sperren und Speicher; Gelöschtes nicht", async () => {
    const openDoc = await upload("offen.txt");
    const soon = await upload("vertrag.txt");
    const late = await upload("spaeter.txt");
    const old2024 = await upload("2024.txt");
    const deleted = await upload("weg.txt");
    const day = heute();
    await classify(soon.id, {
      art: "freiwillig",
      entstanden: "2024-03-01",
      freiwilligBis: addDays(day, 30),
      titel: "Vertrag",
    });
    await classify(late.id, { art: "freiwillig", entstanden: "2024-03-01", freiwilligBis: addDays(day, 200) });
    await classify(old2024.id, { art: "beleg", entstanden: "2024-06-01" });
    await classify(deleted.id, { art: "frei", entstanden: "2024-06-01" });
    // Frei Abgelegtes löscht dieselbe Person sofort
    expect((await send(owner, "POST", `/api/dokumente/${deleted.id}/loeschung`)).status).toBe(201);
    // Ein offener Antrag: freiwillig mit abgelaufener Frist braucht eine zweite Person
    const request = await upload("antrag.txt");
    await t.sql`insert into einordnungen (dokument_id, art, entstanden, frist_bis)
                values (${request.id}, 'freiwillig', '2020-01-01', '2021-01-01')`;
    expect((await send(owner, "POST", `/api/dokumente/${request.id}/loeschung`)).status).toBe(201);
    await send(owner, "POST", "/api/sperren", { grund: "Außenprüfung", von: "2024-01-01", bis: "2024-12-31" });

    const s = await start(owner);
    expect(s).toMatchObject({ eingang: 1, gesamt: 5, diesesJahr: 5, loeschantraege: 1 });
    expect(s.fristen!.anzahl).toBe(1);
    expect(s.fristen!.naechste).toEqual([
      expect.objectContaining({ id: soon.id, titel: "Vertrag", fristBis: addDays(day, 30) }),
    ]);
    // gesperrt: entstanden 2024 und eingeordnet (vertrag, spaeter, 2024)
    expect(s.sperren).toEqual({ aktiv: 1, dokumente: 3 });
    expect(s.speicher!.dateien).toBe(5);
    expect(s.speicher!.bytes).toBeGreaterThan(0);
    expect(s.quellen).toEqual({ postfaecher: [], ordner: null, paperless: null });
    expect(openDoc.id).toBeTruthy();
    // Die Steuerberatung sieht dieselben Zahlen
    // Der freie Platz des Datenträgers ändert sich zwischen zwei Abfragen; alles andere ist gleich
    const withoutDisk = (x: Start) => ({ ...x, speicher: { ...x.speicher, datentraeger: undefined } });
    expect(withoutDisk(await start(taxAdvisor))).toEqual(withoutDisk(s));
  });

  it("der Prüfer bekommt nur Zahlen seines Zeitraums, ohne Betrieb", async () => {
    const s = await start(auditor);
    // Im Zeitraum 2024 liegen vertrag, spaeter, 2024 und der Antrag (2020) nicht; Eingang zählt nach Eingangstag
    expect(Object.keys(s).sort()).toEqual(["diesesJahr", "eingang", "gesamt", "verlauf", "vorjahr"]);
    expect(s).toEqual({
      eingang: 0,
      gesamt: 3,
      diesesJahr: 3,
      vorjahr: 0,
      verlauf: [...Array(11).fill(0), 3],
    });
  });

  it("Kacheln aus Ansichten je Zugang, nur sichtbare, im Audit-Log; gelöschte Ansichten verschwinden", async () => {
    const own = (await (
      await send(owner, "POST", "/api/ansichten", { name: "Pflicht", parameter: { gruppe: "pflicht" } })
    ).json()) as { id: string };
    const shared = (await (
      await send(owner, "POST", "/api/ansichten", { name: "Alle", parameter: {}, fuerAlle: true })
    ).json()) as { id: string };
    const foreign = (await (
      await send(taxAdvisor, "POST", "/api/ansichten", { name: "STB", parameter: {} })
    ).json()) as {
      id: string;
    };
    const setTiles = (cookie: string, views: string[]) =>
      send(cookie, "PUT", "/api/start/kacheln", { ansichten: views });
    expect((await setTiles(owner, [shared.id, own.id])).status).toBe(200);
    expect(await (await send(owner, "GET", "/api/start/kacheln")).json()).toEqual({
      ansichten: [shared.id, own.id],
    });
    expect((await setTiles(owner, [foreign.id])).status).toBe(404);
    expect((await setTiles(taxAdvisor, [shared.id, foreign.id])).status).toBe(200);
    expect((await setTiles(auditor, [shared.id])).status).toBe(404);
    expect((await setTiles(auditor, [])).status).toBe(200);
    // Reihenfolge ändern, dann die Ansicht löschen: die Kachel geht bei allen mit
    expect((await setTiles(owner, [own.id, shared.id])).status).toBe(200);
    await send(owner, "DELETE", `/api/ansichten/${shared.id}`);
    expect(await (await send(taxAdvisor, "GET", "/api/start/kacheln")).json()).toEqual({ ansichten: [foreign.id] });
    const log = await t.sql<{ action: string; actor: string | null }[]>`
      select action, actor from audit_log where table_name = 'start_kacheln' order by seq`;
    expect(log.map((e) => e.action)).toEqual([
      "INSERT",
      "INSERT",
      "INSERT",
      "INSERT",
      "UPDATE",
      "UPDATE",
      "DELETE",
      "DELETE",
    ]);
    expect(log.slice(0, 5).every((e) => e.actor?.startsWith("nutzer:"))).toBe(true);
    const [chain] = await t.sql<{ n: number }[]>`select count(*)::int as n from belegt_integrity_problems(10)`;
    expect(chain!.n).toBe(0);
  });
});
