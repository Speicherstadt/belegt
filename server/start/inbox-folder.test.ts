import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App, AppUmgebung } from "../http/gemeinsam.ts";
import { startRoutes } from "../http/start.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import type { Start } from "./start.ts";

describe.skipIf(!testDatenbankUrl)("Startseite mit Eingangsordner gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());

  it("nennt den Eingangsordner als Quelle, wenn der Server einen hat", async () => {
    const app: App = new Hono();
    app.use(async (c, next) => {
      c.set("nutzer", { id: "x", role: "inhaber" } as never);
      await next();
    });
    startRoutes(app, { db: t.db, eingangsordner: true } as AppUmgebung);
    const s = (await (await app.request("/api/start")).json()) as Start;
    expect(s.quellen?.ordner).toEqual({ letzterEingang: null });
  });
});
