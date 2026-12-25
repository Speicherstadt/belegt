import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";

/** Wie viele Prüfungen gerade laufen und wie viele es höchstens zugleich waren */
const checks = vi.hoisted(() => ({ running: 0, most: 0, runs: 0 }));
vi.mock("../dokumente/dokumente.ts", async (original) => {
  const module = await original<typeof import("../dokumente/dokumente.ts")>();
  const pruefen: typeof module.pruefen = async (db) => {
    checks.runs++;
    checks.most = Math.max(checks.most, ++checks.running);
    return module.pruefen(db).finally(() => checks.running--);
  };
  return { ...module, pruefen };
});

describe.skipIf(!testDatenbankUrl)("Prüfungen zugleich", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("inhaber@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("Prüfung und Verfahrensdokumentation prüfen nie zweimal zugleich, und jede Anfrage bekommt ihr Ergebnis", async () => {
    const paths = ["/api/pruefung", "/api/verfahrensdoku", "/api/pruefung", "/api/verfahrensdoku", "/api/pruefung"];
    const results = await Promise.all(paths.map((path) => t.anfrage(path, {}, cookie)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await results[0]!.json()).toMatchObject({ ok: true, befunde: [] });
    expect(checks.most).toBe(1);
    // Die nächste Anfrage prüft wieder selbst, statt ein altes Ergebnis zu zeigen
    const before = checks.runs;
    await t.anfrage("/api/pruefung", {}, cookie);
    expect(checks.runs).toBe(before + 1);
  });
});
