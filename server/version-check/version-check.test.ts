import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { VERSION } from "../runtime.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { verfahrensdoku } from "../verfahrensdoku/verfahrensdoku.ts";
import { checkForUpdate, fetchNewestVersion, isNewer, newestStable, RELEASES_URL } from "./version-check.ts";

/* Hinweis auf neue Versionen (docs/betrieb.md#neue-version). GitHub ist hier immer nachgebaut, höchstens auf localhost. */

const release = (tag_name: string, rest: object = {}) => ({ tag_name, draft: false, prerelease: false, ...rest });

describe("Versionen vergleichen", () => {
  it.each([
    ["0.1.5", "0.1.4", true],
    ["0.10.0", "0.9.9", true],
    ["1.0.0", "0.99.99", true],
    ["0.1.4", "0.1.4", false],
    ["0.1.3", "0.1.4", false],
    // Ein Release Candidate liegt vor seiner fertigen Version und nach der vorigen
    ["0.2.0", "0.2.0-rc.1", true],
    ["0.1.9", "0.2.0-rc.1", false],
    // Zusätze zum Build zählen nicht (Semver 10)
    ["0.2.0", "0.2.0+abc123", false],
    // Ein Stand, der keine Version ist, bekommt keinen Hinweis
    ["9.0.0", "edge", false],
    ["9.0.0", "", false],
  ])("%s neuer als %s: %s", (latest, installed, expected) => {
    expect(isNewer(latest, installed)).toBe(expected);
  });

  it("nimmt aus der Liste die höchste stabile Version, nicht die zuletzt erschienene", () => {
    expect(
      newestStable([
        release("v0.1.9"),
        release("v0.3.0-rc.1", { prerelease: true }),
        release("v0.4.0-rc.1"),
        release("v0.5.0", { prerelease: true }),
        release("v0.6.0", { draft: true }),
        release("v0.10.0"),
        release("v0.2.0"),
      ]),
    ).toBe("0.10.0");
  });

  it.each([
    ["ein Skript", "v9.0.0<script>"],
    ["ein Pfad", "v9.0.0/../../../fremd"],
    ["ein Zeilenumbruch", "v9.0.0\n"],
    ["führende Nullen", "v09.0.0"],
    ["riesige Zahlen", "v99999999999999999999.0.0"],
    ["nur zwei Teile", "v9.0"],
  ])("übergeht einen Namen, der keine Version ist: %s", (_was, tag) => {
    expect(newestStable([release(tag)])).toBeNull();
  });

  it("wirft bei einer Antwort, die keine Liste von Releases ist", () => {
    for (const body of [{ message: "Not Found" }, null, [1], [{ name: "ohne Tag" }]])
      expect(() => newestStable(body)).toThrow();
  });
});

describe("Liste bei GitHub", () => {
  let server: Server | undefined;
  const serve = async (listener: RequestListener) => {
    server = createServer(listener);
    await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    return (_url: string, init: RequestInit) => fetch(url, init);
  };
  const stop = () => {
    server?.closeAllConnections();
    server?.close();
  };

  it("fragt genau eine feste Adresse und nennt dabei nichts über die Installation", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const newest = await fetchNewestVersion(async (url, init) => {
      calls.push({ url, init });
      return Response.json([release("v0.2.0")]);
    });
    expect(newest).toBe("0.2.0");
    expect(calls.map((c) => c.url)).toEqual([RELEASES_URL]);
    expect(new URL(RELEASES_URL).origin).toBe("https://api.github.com");
    expect(calls[0]!.init.redirect).toBe("error");
    expect(calls[0]!.init.headers).toEqual({ accept: "application/vnd.github+json", "user-agent": "belegt" });
    expect(calls[0]!.init.body).toBeUndefined();
  });

  it("folgt keiner Weiterleitung", async () => {
    const paths: (string | undefined)[] = [];
    const get = await serve((req, res) => {
      paths.push(req.url);
      res.writeHead(302, { location: "/fremd" }).end();
    });
    await expect(fetchNewestVersion(get)).rejects.toThrow();
    expect(paths).toEqual(["/"]);
    stop();
  });

  it("bricht bei einer zu großen Antwort ab, auch ohne Angabe der Länge", async () => {
    const get = await serve((_req, res) => {
      const more = () => {
        while (!res.destroyed && res.write(" ".repeat(64 * 1024)));
      };
      res.on("drain", more);
      more();
    });
    await expect(fetchNewestVersion(get)).rejects.toThrow("zu groß");
    stop();
  });

  it("bricht nach dem Zeitlimit ab, auch mitten in der Antwort", async () => {
    const get = await serve((_req, res) => {
      res.write("[");
    });
    // Vitest läuft unter Node; dessen fetch verliert mit redirect „error“ manchmal den Abbruch, sobald die Antwort begonnen
    // hat. Bun, unter dem Belegt läuft, tut das nicht
    const follow: typeof get = (url, init) => get(url, { ...init, redirect: "follow" });
    await expect(fetchNewestVersion(follow, { timeoutMs: 200 })).rejects.toThrow();
    stop();
  });

  it("wirft bei einem Fehler des Dienstes", async () => {
    await expect(fetchNewestVersion(async () => new Response("", { status: 403 }))).rejects.toThrow("403");
  });
});

describe.skipIf(!testDatenbankUrl)("Hinweis auf neue Versionen", { timeout: 30_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let advisor: string;
  const path = "/api/versionspruefung";
  const NEW = "99.1.0";

  const json = (body: unknown) => ({
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const state = async () => (await t.anfrage(path, {}, owner)).json();
  const turn = (an: boolean) => t.anfrage(path, json({ an }), owner);
  /** Ein Lauf des Workers gegen ein nachgebautes GitHub; zählt die Anfragen */
  const run = async (answer: () => Response | Promise<Response> = () => Response.json([release(`v${NEW}`)])) => {
    const calls: string[] = [];
    await checkForUpdate(t.db, async (url) => {
      calls.push(url);
      return answer();
    }).catch(() => {});
    return calls.length;
  };
  const oneDayLater = () => t.db.execute(sql`update versionspruefung set versucht_am = versucht_am - interval '1 day'`);
  const operation = async () =>
    (await verfahrensdoku(t.db, { abrufMinuten: 5, version: "test" })).abschnitte
      .find((a) => a.titel.startsWith("7."))!
      .absaetze.join("\n");

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    advisor = await zugangAnlegen(t, owner, "stb@example.org", { rolle: "steuerberatung" });
  });
  afterAll(() => t?.aufraeumen());
  beforeEach(async () => {
    await turn(false);
    await t.db.execute(sql`delete from versionspruefung`);
  });

  it("ist ab Werk aus und fragt dann nie", async () => {
    const [row] = await t.db.execute<{ standard: string }>(sql`
      select column_default as standard from information_schema.columns
       where table_name = 'versionspruefung_einstellungen' and column_name = 'an'`);
    expect(row!.standard).toBe("false");
    expect(await state()).toEqual({ an: false, installiert: VERSION, geprueftAm: null, neu: null });
    expect(await run()).toBe(0);
    expect(await operation()).not.toContain("GitHub");
  });

  it("nennt eingeschaltet die neue Version mit einem selbst gebauten Link, höchstens eine Anfrage am Tag", async () => {
    expect((await turn(true)).status).toBe(200);
    expect(await run(() => Response.json([release(`v${NEW}`, { html_url: "https://boese.example/" })]))).toBe(1);
    expect(await state()).toEqual({
      an: true,
      installiert: VERSION,
      geprueftAm: expect.any(String),
      neu: { version: NEW, hinweise: `https://github.com/Speicherstadt/belegt/releases/tag/v${NEW}` },
    });
    expect(await run()).toBe(0);
    // Aus und wieder an löst keine zweite Anfrage am selben Tag aus
    await turn(false);
    await turn(true);
    expect(await run()).toBe(0);
    await oneDayLater();
    expect(await run()).toBe(1);
  });

  it("fragt bei gleichzeitigen Läufen nur einmal", async () => {
    await turn(true);
    expect((await Promise.all([run(), run(), run()])).reduce((a, b) => a + b)).toBe(1);
  });

  it("sagt nichts, wenn die installierte Version die neueste ist", async () => {
    await turn(true);
    await run(() => Response.json([release(`v${VERSION}`)]));
    expect(await state()).toMatchObject({ geprueftAm: expect.any(String), neu: null });
  });

  it("behält nach einem Fehler den alten Stand und versucht es erst am nächsten Tag wieder", async () => {
    await turn(true);
    expect(await run(() => Promise.reject(new Error("kein Netz")))).toBe(1);
    expect(await state()).toMatchObject({ an: true, geprueftAm: null, neu: null });
    expect(await run()).toBe(0);
    await oneDayLater();
    await run();
    const before = await state();
    await oneDayLater();
    expect(await run(() => new Response("", { status: 503 }))).toBe(1);
    expect(await state()).toEqual(before);
  });

  it("zeigt nach dem Ausschalten nichts mehr", async () => {
    await turn(true);
    await run();
    await turn(false);
    expect(await state()).toMatchObject({ an: false, geprueftAm: null, neu: null });
  });

  it("sieht und schaltet nur der Inhaber; das Schalten steht im Audit-Log, die tägliche Anfrage nicht", async () => {
    expect((await t.anfrage(path, {}, advisor)).status).toBe(403);
    expect((await t.anfrage(path, json({ an: true }), advisor)).status).toBe(403);
    expect((await t.anfrage(path, json({ an: "ja" }), owner)).status).toBe(400);
    await turn(true);
    await run();
    const log = await t.db.execute<{ table_name: string; actor: string; an: boolean }>(sql`
      select table_name, actor, (new_value->>'an')::boolean as an from audit_log
       where table_name like 'versionspruefung%' order by seq desc`);
    expect(log[0]).toEqual({
      table_name: "versionspruefung_einstellungen",
      actor: "nutzer:anna@example.org",
      an: true,
    });
    expect([...log].every((l) => l.table_name === "versionspruefung_einstellungen")).toBe(true);
  });

  it("steht eingeschaltet in der Verfahrensdokumentation", async () => {
    await turn(true);
    expect(await operation()).toContain("Einmal am Tag fragt der Server bei GitHub");
  });
});
