import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";

/*
 * Bun trennt eine Anfrage ohne Inhalt, auf die 10 Sekunden lang nichts kommt. Die Prüfung eines großen Archivs dauert
 * länger; der Server (server/index.ts) hebt die Grenze darum für die Anfragen auf, die longRequest nennt.
 */
describe.skipIf(!testDatenbankUrl)("Anfragen, die lange dauern dürfen", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const reported: string[] = [];
  const id = "00000000-0000-4000-8000-000000000001";

  beforeAll(async () => {
    t = await testApp({
      longRequest: (req, seconds) => reported.push(`${req.method} ${new URL(req.url).pathname} ${seconds}`),
    });
    cookie = (await t.registrieren("inhaber@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  const reportedFor = async (
    method: string,
    path: string,
    { as = cookie, body }: { as?: string; body?: string } = {},
  ) => {
    reported.length = 0;
    const res = await t.anfrage(path, { method, body }, as);
    await res.arrayBuffer();
    return reported;
  };

  it.each([
    ["GET", "/api/pruefung"],
    ["GET", "/api/verfahrensdoku"],
    ["POST", "/api/kette/pruefen"],
    ["GET", `/api/dokumente/${id}/enthaltene-mail`],
    ["GET", `/api/dokumente/${id}/seiten`],
    ["GET", `/api/dokumente/${id}/seiten/1`],
    ["GET", `/api/dokumente/${id}/seiten/1/text`],
    ["GET", `/api/dokumente/${id}/suche`],
    ["POST", `/api/loeschungen/${id}/bestaetigen`],
    ["POST", `/api/quellen/${id}/abrufen`],
    ["GET", `/api/quellen/${id}/ordner`],
    ["POST", "/api/firmenzugang/abgleichen"],
  ])("hebt die Grenze für %s %s auf, bis die Antwort fertig ist", async (method, path) => {
    expect(await reportedFor(method, path)).toEqual([`${method} ${path} 0`, `${method} ${path} 10`]);
  });

  it.each(["/api/export", "/api/dokumente/zip", `/api/dokumente/${id}/datei`])(
    "hebt sie für GET %s auch für das Senden auf",
    async (path) => {
      expect(await reportedFor("GET", path)).toEqual([`GET ${path} 0`]);
    },
  );

  it("meldet keine andere, keine ohne Anmeldung und keine mit Inhalt, der stocken könnte", async () => {
    expect(await reportedFor("GET", "/api/dokumente")).toEqual([]);
    expect(await reportedFor("GET", "/api/pruefung", { as: "" })).toEqual([]);
    expect(await reportedFor("POST", "/api/kette/pruefen", { body: "{}" })).toEqual([]);
  });
});

const SERVER = `const s = Bun.serve({ port: 0, idleTimeout: 1, fetch: async (req, server) => {
  if (new URL(req.url).pathname === "/lang") server.timeout(req, 0);
  await Bun.sleep(8000); return new Response(String(req.body)); } });
  console.log(s.port);`;

it("server.timeout(req, 0) hält eine Anfrage ohne Inhalt offen, ohne trennt Bun sie", { timeout: 40_000 }, async () => {
  const server = spawn("bun", ["-e", SERVER]);
  try {
    const port = Number(String((await once(server.stdout, "data"))[0]));
    const ask = (path: string, method: string) =>
      fetch(`http://127.0.0.1:${port}${path}`, { method }).then(
        (r) => r.text(),
        () => "getrennt",
      );
    expect(await Promise.all([ask("/lang", "GET"), ask("/lang", "POST"), ask("/kurz", "GET")])).toEqual([
      "null",
      "null",
      "getrennt",
    ]);
  } finally {
    server.kill("SIGKILL");
  }
});
