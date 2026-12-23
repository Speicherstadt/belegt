import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateAndGrantPermissions } from "../db/migrations.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";

/*
 * Angriffe auf die verlängerte Aufbewahrung (docs/fristen.md, docs/zugaenge.md): Wer nicht der Inhaber mit Sitzung
 * ist, setzt und entfernt keine Verlängerung; an den Triggern vorbei geht es auch mit der Datenbankrolle der App
 * nicht; gleichzeitig verlängern und löschen endet nie mit einem gelöschten Dokument, dessen Verlängerung gilt.
 * Fristenden von Hand nach § 147 Abs. 3 und 4 AO: Buchungsbeleg von 2012 endet am 31.12.2020.
 */
describe.skipIf(!testDatenbankUrl)("Verlängerte Aufbewahrung: Angriffe gegen Postgres", () => {
  const appRolle = `belegt_verlaengerung_${process.pid}`;
  const passwort = "rollen-test-passwort";
  let t: Awaited<ReturnType<typeof testApp>>;
  let app: postgres.Sql;
  let inhaber: string;
  let kanzlei: string;
  let nummer = 0;
  const json = (body: unknown, kopf: Record<string, string> = {}): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json", ...kopf },
    body: JSON.stringify(body),
  });

  async function dokument(entstanden = "2012-05-10"): Promise<string> {
    const form = new FormData();
    const name = `angriff-${++nummer}`;
    form.append("datei", new File([new TextEncoder().encode(name)], `${name}.pdf`));
    const d = await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, inhaber)).json();
    await t.anfrage(`/api/dokumente/${d.id}/einordnung`, json({ art: "beleg", entstanden }), inhaber);
    return d.id;
  }
  const verlaengern = (id: string, eingabe: unknown, cookie = inhaber) =>
    t.anfrage(`/api/dokumente/${id}/verlaengerung`, json(eingabe), cookie);
  const bis = async (id: string) =>
    (await t.sql`select belegt_verlaengert_bis(${id})::text as bis`)[0]?.bis as string | null;
  const zeilen = async (id: string) =>
    Number((await t.sql`select count(*) as n from verlaengerungen where dokument_id = ${id}`)[0]?.n);

  /** Führt sql als App-Rolle in einer Transaktion aus, die zurückgerollt wird, und gibt den Fehler zurück */
  async function alsApp(befehl: string): Promise<string | null> {
    try {
      await app.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test:angriff', true)`;
        await tx.unsafe(befehl);
        throw new Error("__zurueck__");
      });
    } catch (err) {
      const meldung = err instanceof Error ? err.message : String(err);
      return meldung === "__zurueck__" ? null : meldung;
    }
    return null;
  }

  beforeAll(async () => {
    t = await testApp();
    await t.sql.unsafe(`drop role if exists "${appRolle}"`).catch(() => {});
    await t.sql.unsafe(
      `create role "${appRolle}" login password '${passwort}' nosuperuser nocreatedb nocreaterole noinherit`,
    );
    const u = new URL(testDatenbankUrl!);
    u.username = appRolle;
    u.password = passwort;
    await migrateAndGrantPermissions(testDatenbankUrl!, u.toString());
    app = postgres(u.toString(), { max: 1, onnotice: () => {} });
    inhaber = (await t.registrieren("anna@example.org")).cookie;
    kanzlei = await zugangAnlegen(t, inhaber, "kanzlei@example.org", { rolle: "steuerberatung" });
  }, 60_000);

  afterAll(async () => {
    await app?.end();
    if (!t) return;
    await t.sql.unsafe(`drop owned by "${appRolle}"`).catch(() => {});
    await t.aufraeumen();
    const u = new URL(testDatenbankUrl!);
    u.pathname = "/postgres";
    const p = postgres(u.toString(), { max: 1, onnotice: () => {} });
    await p.unsafe(`drop role if exists "${appRolle}"`).catch(() => {});
    await p.end();
  });

  it("lässt nur den Inhaber mit Sitzung verlängern und entfernen, ohne Fremden zu verraten, ob es das Dokument gibt", async () => {
    const frei = await dokument();
    const verlaengert = await dokument();
    expect((await verlaengern(verlaengert, { art: "unbefristet" })).status).toBe(201);
    const gibtEsNicht = "00000000-0000-4000-8000-000000000000";

    const fremde: Record<string, { kopf: Record<string, string>; cookie?: string; status: number }> = {
      "ohne Anmeldung": { kopf: {}, status: 401 },
      steuerberatung: { kopf: {}, cookie: kanzlei, status: 403 },
      pruefer: {
        kopf: {},
        cookie: await zugangAnlegen(t, inhaber, "pruefer@example.org", {
          rolle: "pruefer",
          zeitraum: { von: "2000-01-01", bis: "2099-12-31" },
        }),
        status: 403,
      },
      "mitarbeiter lesen": {
        kopf: {},
        cookie: await zugangAnlegen(t, inhaber, "lesen@example.org", {
          rolle: "mitarbeiter",
          recht: "lesen",
          sichtbereich: {},
        }),
        status: 403,
      },
      "mitarbeiter bearbeiten": {
        kopf: {},
        cookie: await zugangAnlegen(t, inhaber, "bearbeiten@example.org", {
          rolle: "mitarbeiter",
          recht: "bearbeiten",
          sichtbereich: {},
        }),
        status: 403,
      },
      "token lesen": { kopf: { authorization: `Bearer ${await tokenAnlegen(t, inhaber, "lesen")}` }, status: 403 },
      "token schreiben": {
        kopf: { authorization: `Bearer ${await tokenAnlegen(t, inhaber, "schreiben")}` },
        status: 403,
      },
      "token ungültig": { kopf: { authorization: "Bearer belegt_gibt-es-nicht" }, status: 401 },
    };
    for (const [wer, { kopf, cookie, status }] of Object.entries(fremde)) {
      const antworten: string[] = [];
      for (const [id, eingabe] of [
        [frei, { art: "unbefristet" }],
        [frei, { art: "bis", bis: "2099-12-31" }],
        [verlaengert, { art: "keine" }],
        [verlaengert, { art: "bis", bis: "2021-01-01" }],
        [gibtEsNicht, { art: "unbefristet" }],
      ] as const) {
        // Auch mit abschließendem Schrägstrich und kodiertem Pfad kein Weg an der Liste erlaubter Aufrufe vorbei
        for (const pfad of [
          `/api/dokumente/${id}/verlaengerung`,
          `/api/dokumente/${id}/verlaengerung/`,
          `/api/dokumente/${id}/verl%61engerung`,
          `/api/dokumente/${id}/einordnung/../verlaengerung`,
        ]) {
          const res = await t.anfrage(pfad, json(eingabe, kopf), cookie);
          expect([wer, pfad, res.status]).not.toEqual([wer, pfad, 201]);
          expect(res.status, `${wer} ${pfad}`).toBeGreaterThanOrEqual(400);
          if (pfad.endsWith("/verlaengerung") && !pfad.includes("..")) {
            expect(res.status, `${wer} ${pfad}`).toBe(status);
            antworten.push(`${res.status} ${await res.text()}`);
          }
        }
      }
      // Dieselbe Antwort für ein vorhandenes und ein erfundenes Dokument
      expect(new Set(antworten).size, wer).toBe(1);
    }
    expect(await bis(frei)).toBeNull();
    expect(await zeilen(frei)).toBe(0);
    expect(await bis(verlaengert)).toBe("infinity");
    expect(await zeilen(verlaengert)).toBe(1);
  });

  it("lehnt eine Anfrage von einer fremden Seite mit dem Cookie des Inhabers ab (CSRF)", async () => {
    const id = await dokument();
    const fremd: Record<string, string>[] = [
      { origin: "https://boese.example" },
      { origin: "null" },
      { origin: "http://localhost:3000.boese.example" },
      // Formular einer fremden Seite: kein Preflight, weil text/plain
      { origin: "https://boese.example", "content-type": "text/plain" },
    ];
    for (const kopf of fremd) {
      const res = await t.anfrage(`/api/dokumente/${id}/verlaengerung`, json({ art: "unbefristet" }, kopf), inhaber);
      expect(res.status, JSON.stringify(kopf)).toBe(403);
    }
    // Ändern nie über GET
    expect((await t.anfrage(`/api/dokumente/${id}/verlaengerung?art=unbefristet`, {}, inhaber)).status).not.toBe(201);
    expect(await zeilen(id)).toBe(0);
  });

  it("nimmt nur die drei Formen an: falsche Typen, Übergrößen und fremde Felder schreiben keine Zeile", async () => {
    const id = await dokument();
    for (const eingabe of [
      null,
      [],
      "unbefristet",
      { art: ["unbefristet"] },
      { art: "bis", bis: 20411231 },
      { art: "bis", bis: ["2041-12-31"] },
      { art: "bis", bis: { toString: "2041-12-31" } },
      { art: "bis", bis: "infinity" },
      { art: "bis", bis: "2041-12-31T00:00:00Z" },
      { art: "bis", bis: "2041-12-31'; drop table verlaengerungen; --" },
      { art: "bis", bis: "10000-01-01" },
      { art: "bis", bis: "-2041-12-31" },
      { art: "bis", bis: " 2041-12-31" },
      { art: "bis", bis: "2041-12-31\u0000" },
      { art: "bis", bis: `2041-12-31${"9".repeat(100_000)}` },
      { art: "BIS", bis: "2041-12-31" },
      { art: `unbefristet${"x".repeat(1_000_000)}` },
    ]) {
      const res = await verlaengern(id, eingabe);
      expect(res.status, JSON.stringify(eingabe)?.slice(0, 80)).toBe(400);
    }
    const roh = (body: string) =>
      t.anfrage(
        `/api/dokumente/${id}/verlaengerung`,
        { method: "POST", headers: { "content-type": "application/json" }, body },
        inhaber,
      );
    expect((await roh("{")).status).toBe(400);
    expect((await roh("")).status).toBe(400);
    expect(await zeilen(id)).toBe(0);

    // Fremde Felder ändern nichts an dem, was der Server selbst setzt: Dokument, Zeitpunkt, Art
    const anderes = await dokument();
    const res = await verlaengern(id, {
      art: "bis",
      bis: "2041-12-31",
      unbefristet: true,
      dokumentId: anderes,
      dokument_id: anderes,
      erstelltAm: "2999-01-01T00:00:00Z",
      id: "00000000-0000-4000-8000-000000000001",
      __proto__: { art: "unbefristet" },
    });
    expect(res.status).toBe(201);
    const zeile = await res.json();
    expect(zeile).toMatchObject({ dokumentId: id, bis: "2041-12-31", unbefristet: false });
    expect(zeile.id).not.toBe("00000000-0000-4000-8000-000000000001");
    expect(Date.parse(zeile.erstelltAm)).toBeLessThan(Date.now() + 60_000);
    expect(await zeilen(anderes)).toBe(0);
    // Der späteste Tag, den die Schnittstelle annimmt, bleibt ein Tag und wird nicht zu „bis auf Weiteres“
    expect((await verlaengern(id, { art: "bis", bis: "9999-12-31" })).status).toBe(201);
    expect(await bis(id)).toBe("9999-12-31");
  });

  it("meldet einen Fehler der Datenbank, der keine Regel ist, nicht mit seiner Meldung nach außen", async () => {
    const id = await dokument();
    // Fristende 31.12.2020; die Meldung des Triggers ist für Menschen, mehr als sie steht nicht in der Antwort
    const res = await verlaengern(id, { art: "bis", bis: "2020-12-31" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ fehler: "Die Verlängerung muss nach dem Fristende am 2020-12-31 liegen" });
  });

  it.each([
    ["eine Verlängerung ändern", "update verlaengerungen set bis = '2021-01-01', unbefristet = false"],
    ["den Zeitpunkt einer Verlängerung ändern", "update verlaengerungen set erstellt_am = '1970-01-01'"],
    ["eine Verlängerung löschen", "delete from verlaengerungen"],
    ["die Tabelle leeren", "truncate verlaengerungen"],
    ["die Tabelle samt Abhängigem leeren", "truncate verlaengerungen cascade"],
    ["den Prüf-Trigger abschalten", "alter table verlaengerungen disable trigger verlaengerungen_pruefen"],
    ["den Trigger auf loeschungen abschalten", "alter table loeschungen disable trigger loeschungen_verlaengerung"],
    ["alle Trigger abschalten", "alter table verlaengerungen disable trigger all"],
    ["den Trigger auf loeschungen entfernen", "drop trigger loeschungen_verlaengerung on loeschungen"],
    ["die Trigger als Replika übergehen", "set session_replication_role = replica"],
    [
      "die Prüfung der Löschung ersetzen",
      "create or replace function belegt_loeschung_verlaengerung() returns trigger language plpgsql as $$ begin return new; end $$",
    ],
    [
      "die Auskunft über die Verlängerung ersetzen",
      "create or replace function belegt_verlaengert_bis(dokument uuid) returns date language sql stable as $$ select null::date $$",
    ],
    [
      "die Tabelle mit einer eigenen überdecken",
      "create temp table verlaengerungen (id uuid, dokument_id uuid, bis date, unbefristet boolean, erstellt_am timestamptz)",
    ],
    ["die Tabelle entfernen", "drop table verlaengerungen cascade"],
    ["die Anmeldung als versiegelt entfernen", "delete from sealed_tables where table_name = 'verlaengerungen'"],
    ["das Audit-Log der Verlängerung ändern", "update audit_log set actor = 'x' where table_name = 'verlaengerungen'"],
  ])("verweigert der Datenbankrolle der App, %s", async (_name, befehl) => {
    const id = await dokument();
    expect((await verlaengern(id, { art: "unbefristet" })).status).toBe(201);
    expect(await alsApp(befehl)).not.toBeNull();
    expect(await bis(id)).toBe("infinity");
  });

  it("hält die Löschung auch für die Datenbankrolle der App auf und lässt sie den Zeitpunkt nicht fälschen", async () => {
    const id = await dokument();
    expect((await verlaengern(id, { art: "unbefristet" })).status).toBe(201);
    expect(await alsApp(`insert into loeschungen (dokument_id, beantragt_von) values ('${id}', 'x')`)).toMatch(
      /bis auf Weiteres/,
    );
    expect(
      await alsApp(`insert into loeschungen (dokument_id, beantragt_von, bestaetigt_von, bestaetigt_am)
                    values ('${id}', 'x', 'y', now())`),
    ).not.toBeNull();
    // Rückdatiert: Der Zeitpunkt kommt vom Trigger, die Zeile steht in der Reihenfolge, in der sie kam, und im Audit-Log
    await app.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test:angriff', true)`;
      await tx`insert into verlaengerungen (dokument_id, bis, erstellt_am) values (${id}, '2098-12-31', '1970-01-01')`;
    });
    const [neueste] = await t.sql`
      select bis::text as bis, erstellt_am > now() - interval '1 minute' as jetzt
        from verlaengerungen where dokument_id = ${id} order by erstellt_am desc, id desc limit 1`;
    expect(neueste).toMatchObject({ bis: "2098-12-31", jetzt: true });
    const [audit] = await t.sql`
      select actor, new_value ->> 'erstellt_am' > '2000' as jetzt from audit_log
       where table_name = 'verlaengerungen' and new_value ->> 'dokument_id' = ${id} order by seq desc limit 1`;
    expect(audit).toMatchObject({ actor: "test:angriff", jetzt: true });
    // Kette, Kopf und Siegel stimmen danach
    expect(await t.sql`select * from belegt_integrity_problems()`).toEqual([]);
  });

  it("lässt keine Löschung mit einem Stand von vor der Verlängerung zu (Transaktion mit altem Snapshot)", async () => {
    const id = await dokument();
    for (const stufe of ["repeatable read", "serializable"]) {
      const fehler = await t.sql
        .begin(`isolation level ${stufe}`, async (tx) => {
          await tx`select set_config('belegt.actor', 'test:angriff', true)`;
          // Der Snapshot steht, bevor die Verlängerung kommt
          await tx`select count(*) from verlaengerungen`;
          expect((await verlaengern(id, { art: "unbefristet" })).status).toBe(201);
          await tx`insert into loeschungen (dokument_id, beantragt_von) values (${id}, 'x')`;
          return null;
        })
        .catch((err: Error) => err.message);
      expect(fehler, stufe).not.toBeNull();
    }
    expect(await t.sql`select 1 from loeschungen where dokument_id = ${id}`).toEqual([]);
  });

  it("endet bei gleichzeitigem Verlängern und Bestätigen der Löschung nie mit beidem", async () => {
    for (let runde = 0; runde < 12; runde++) {
      const id = await dokument();
      const antrag = await (await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, inhaber)).json();
      const bestaetigen = () => t.anfrage(`/api/loeschungen/${antrag.id}/bestaetigen`, { method: "POST" }, kanzlei);
      const eingabe = runde % 2 ? { art: "unbefristet" } : { art: "bis", bis: "2099-12-31" };
      const [a, b] = await Promise.all(
        runde % 4 < 2 ? [verlaengern(id, eingabe), bestaetigen()] : [bestaetigen(), verlaengern(id, eingabe)],
      );
      const [verlaengert, geloescht] = runde % 4 < 2 ? [a!, b!] : [b!, a!];
      const [stand] = await t.sql`
        select belegt_verlaengert_bis(${id}) is not null as verlaengert,
               exists (select 1 from loeschungen where dokument_id = ${id} and bestaetigt_am is not null) as geloescht`;
      // Genau eines gelingt: 201 für die Verlängerung oder 200 für die Löschung, das andere scheitert an der Regel
      expect([
        [201, 409],
        [409, 200],
      ]).toContainEqual([verlaengert.status, geloescht.status]);
      expect(stand?.verlaengert && stand?.geloescht, `Runde ${runde}`).toBe(false);
      expect(stand?.verlaengert, `Runde ${runde}`).toBe(verlaengert.status === 201);
      expect(stand?.geloescht, `Runde ${runde}`).toBe(geloescht.status === 200);
      // Die Datei gibt es genau dann noch, wenn die Verlängerung gewonnen hat
      expect((await t.anfrage(`/api/dokumente/${id}/datei`, {}, inhaber)).status).toBe(stand?.verlaengert ? 200 : 410);
    }
  });

  it("zählt bei gleichzeitigen Änderungen die zuletzt bestätigte, auch gegen ein gleichzeitiges Entfernen", async () => {
    const id = await dokument();
    const antworten = await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        verlaengern(id, i % 2 ? { art: "keine" } : { art: "bis", bis: `20${50 + i}-12-31` }),
      ),
    );
    expect(antworten.map((r) => r.status)).toEqual(Array(16).fill(201));
    // Kein Zeitpunkt doppelt: Die Reihenfolge ist eindeutig und entspricht der, in der die Zeilen geschrieben wurden
    const [r] = await t.sql`
      select count(distinct erstellt_am) = count(*) as eindeutig, count(*) as n from verlaengerungen
       where dokument_id = ${id}`;
    expect(r).toMatchObject({ eindeutig: true, n: "16" });
    const [reihenfolge] = await t.sql`
      select (select array_agg(new_value ->> 'id' order by seq) from audit_log
               where table_name = 'verlaengerungen' and new_value ->> 'dokument_id' = ${id})
           = (select array_agg(id::text order by erstellt_am, id) from verlaengerungen where dokument_id = ${id})
             as gleich`;
    expect(reihenfolge?.gleich).toBe(true);
  });
});
