import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { MAX_UPLOAD } from "./gemeinsam.ts";

const MIB = 1024 * 1024;

/** Eine Anfrage ohne Längenangabe, die mitzählt, wie viel davon gelesen wurde */
function chunked(megabytes: number) {
  const read = { mib: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (read.mib >= megabytes) return controller.close();
        read.mib++;
        controller.enqueue(new Uint8Array(MIB));
      },
    },
    { highWaterMark: 0 },
  );
  return { read, init: { method: "POST", body, duplex: "half" } as RequestInit };
}

describe.skipIf(!testDatenbankUrl)("Größe einer Anfrage gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let importFolder: string;
  // Wie server/index.ts: Die Adresse gehört zur Anfrage, wie sie ankam
  const addresses = new WeakMap<Request, string>();
  beforeAll(async () => {
    importFolder = await mkdtemp(join(tmpdir(), "belegt-body-"));
    t = await testApp({ importOrdner: importFolder, clientIp: (req) => addresses.get(req) });
    owner = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(async () => {
    await t?.aufraeumen();
    await rm(importFolder, { recursive: true, force: true });
  });

  it("prüft Anmeldung, Recht und Herkunft, bevor sie den Inhalt liest", async () => {
    const reader = await zugangAnlegen(t, owner, "s@example.org", { rolle: "steuerberatung" });
    const token = await tokenAnlegen(t, owner, "lesen");
    const cases: [string, Record<string, string>, string | undefined, number][] = [
      ["ohne Anmeldung", {}, undefined, 401],
      ["falsches Token", { authorization: "Bearer falsch" }, undefined, 401],
      ["Token zum Lesen", { authorization: `Bearer ${token}` }, undefined, 403],
      ["Zugang zum Lesen", {}, reader, 403],
      ["fremde Seite", { origin: "https://fremd.example" }, owner, 403],
    ];
    for (const path of ["/api/mails", "/api/dokumente", "/api/paperless/export", "/api/gibt-es-nicht"])
      for (const [name, headers, cookie, status] of cases) {
        const { read, init } = chunked(20);
        const res = await t.anfrage(path, { ...init, headers }, cookie);
        expect({ path, name, status: res.status, mib: read.mib }).toEqual({ path, name, status, mib: 0 });
      }
  });

  it("liest auf öffentlichen Wegen nur kleine Anfragen, mit und ohne Längenangabe", async () => {
    for (const path of ["/api/auth/sign-in/email", "/api/passwort/x", "/api/status", "/api/geteilt/x"]) {
      const { read, init } = chunked(20);
      expect((await t.anfrage(path, init)).status, path).toBe(413);
      expect(read.mib, path).toBe(1);
      const known = { method: "POST", body: new Uint8Array(MIB), headers: { "content-length": String(MIB) } };
      expect((await t.anfrage(path, known)).status, path).toBe(413);
    }
  });

  it("nimmt eine Anmeldung ohne Längenangabe an und kennt dabei die Adresse des Clients", async () => {
    const body = new Blob([JSON.stringify({ email: "anna@example.org", password: "ein-langes-passwort" })]).stream();
    const req = new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    addresses.set(req, "192.0.2.7");
    expect((await t.app.request(req)).status).toBe(200);
    const sessions = await t.sql`select ip_address from session where ip_address = '192.0.2.7'`;
    expect(sessions).toHaveLength(1);
  });

  it("begrenzt Angemeldete wie bisher und lässt den Export aus Paperless-ngx durch", async () => {
    const { init } = chunked(MAX_UPLOAD / MIB + 2);
    expect((await t.anfrage("/api/gibt-es-nicht", init, owner)).status).toBe(413);
    const known = { method: "POST", body: "x", headers: { "content-length": String(MAX_UPLOAD + 2 * MIB) } };
    expect((await t.anfrage("/api/gibt-es-nicht", known, owner)).status).toBe(413);
    const small = chunked(3);
    expect((await t.anfrage("/api/gibt-es-nicht", small.init, owner)).status).toBe(404);
    // Kein ZIP, also 400, aber nicht 413
    expect((await t.anfrage("/api/paperless/export", chunked(1).init, owner)).status).toBe(400);
  });

  it.each(["/api/dokumente", "/api/mails"])(
    "%s: antwortet mit 400, wenn der Inhalt kein Formular ist",
    async (path) => {
      for (const type of ["application/json", "multipart/form-data; boundary=x"]) {
        const res = await t.anfrage(path, { method: "POST", headers: { "content-type": type }, body: "{}" }, owner);
        expect(res.status).toBe(400);
        expect((await res.json()).fehler).toContain("Feld „datei“ fehlt");
      }
      expect((await t.anfrage(path, { method: "POST" }, owner)).status).toBe(400);
    },
  );

  it("antwortet auch über HTTP vor dem Einlesen", async () => {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const { port: address } = probe.address() as { port: number };
    probe.close();
    const { host, port, user, pass, database } = t.sql.options;
    const server = spawn("bun", [join(import.meta.dirname, "../index.ts")], {
      env: {
        ...process.env,
        DATABASE_URL: `postgres://${user}:${pass}@${host[0]}:${port[0]}/${database}`,
        BETTER_AUTH_SECRET: "x".repeat(32),
        BETTER_AUTH_URL: "http://localhost:3000",
        DOCUMENTS_DIR: importFolder,
        PORT: String(address),
      },
    });
    const log: string[] = [];
    server.stdout.on("data", (d) => log.push(String(d)));
    server.stderr.on("data", (d) => log.push(String(d)));
    try {
      await vi.waitFor(() => expect(log.join("")).toContain(`Belegt läuft auf Port ${address}`), 30_000);
      const answer = async (path: string) => {
        const socket = connect(address, "127.0.0.1");
        socket.on("error", () => {});
        // Der Inhalt endet nie: Eine Antwort kommt nur, wenn der Server nicht auf ihn wartet
        socket.write(`POST ${path} HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhallo\r\n`);
        const [data] = await once(socket, "data", { signal: AbortSignal.timeout(8_000) }).finally(() =>
          socket.destroy(),
        );
        return String(data).split("\r\n")[0];
      };
      expect(await answer("/api/mails")).toContain("401");
      expect(await answer("/api/dokumente")).toContain("401");
    } finally {
      server.kill("SIGKILL");
    }
  });
});
