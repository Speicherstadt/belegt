import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testDatenbank, testDatenbankUrl } from "../test-db.ts";
import { opensslDa } from "../zeitstempel/tsa-test.ts";
import { listenHost } from "./smtp.ts";

const V4 = { family: "IPv4", address: "127.0.0.1" } as NetworkInterfaceInfo;
const V6 = { family: "IPv6", address: "::1" } as NetworkInterfaceInfo;

describe("Adresse des SMTP-Journals", () => {
  it("lauscht mit IPv6 auf beiden Protokollen, ohne IPv6 auf IPv4", () => {
    expect(listenHost({ lo: [V4, V6], eth0: [V4] })).toBe("::");
    expect(listenHost({ lo: [V4], eth0: [V4] })).toBe("0.0.0.0");
  });
});

/** Startet server/smtp.ts wie im Betrieb; auf einem Rechner ohne IPv6 prüft das den Rückfall, sonst beide Protokolle */
describe.skipIf(!testDatenbankUrl)("SMTP-Journal als eigener Prozess", { timeout: 60_000 }, () => {
  let sql: Awaited<ReturnType<typeof testDatenbank>>;
  beforeAll(async () => {
    sql = await testDatenbank();
  });
  afterAll(() => sql?.end());

  const freePort = async () => {
    const s = createServer().listen(0, "127.0.0.1");
    await once(s, "listening");
    const { port } = s.address() as { port: number };
    s.close();
    return port;
  };
  const start = (port: number, extra: Record<string, string> = {}) => {
    const { host, port: dbPort, user, pass, database } = sql.options;
    const url = `postgres://${user}:${pass}@${host[0]}:${dbPort[0]}/${database}`;
    const child = spawn("bun", [join(import.meta.dirname, "../smtp.ts")], {
      env: { ...process.env, DATABASE_URL: url, SMTP_PORT: String(port), DOCUMENTS_DIR: "/nonexistent", ...extra },
    });
    const log: string[] = [];
    child.stdout.on("data", (d) => log.push(String(d)));
    child.stderr.on("data", (d) => log.push(String(d)));
    return { child, log };
  };
  const banner = async (port: number, host: string) => {
    const socket = connect(port, host);
    const [data] = await once(socket, "data").finally(() => socket.destroy());
    return String(data);
  };

  const listening = (log: string[], port: number) =>
    vi.waitFor(() => expect(log.join("")).toContain(`auf Port ${port}`), 20_000);

  it("nimmt Verbindungen an; ein zweites Journal am selben Port nennt den Grund und endet mit Code 1", async () => {
    const port = await freePort();
    const first = start(port);
    const second: ReturnType<typeof start>[] = [];
    try {
      await listening(first.log, port);
      expect(await banner(port, "127.0.0.1")).toContain("Belegt SMTP-Journal");
      const ipv6 = Object.values(networkInterfaces()).some((a) => a?.some((i) => i.address === "::1"));
      if (ipv6) expect(await banner(port, "::1")).toContain("Belegt SMTP-Journal");
      const { child, log } = start(port);
      second.push({ child, log });
      await vi.waitFor(() => expect(log.join("")).toContain("EADDRINUSE"), 20_000);
      await vi.waitFor(() => expect(child.exitCode, "Der Prozess läuft weiter").toBe(1), 8_000);
      expect(log.join("")).not.toContain(`auf Port ${port}`);
      expect(first.child.exitCode).toBeNull();
    } finally {
      for (const p of [first, ...second]) p.child.kill("SIGKILL");
    }
  });

  it("endet bei SIGTERM, bevor Docker es abbricht, und verabschiedet offene Verbindungen", async () => {
    const port = await freePort();
    const { child, log } = start(port);
    try {
      await listening(log, port);
      const idle = connect(port, "127.0.0.1");
      const received: string[] = [];
      idle.on("data", (d) => received.push(String(d)));
      await once(idle, "data");
      child.kill("SIGTERM");
      await vi.waitFor(() => expect(child.exitCode).toBe(0), 9_000);
      expect(received.join("")).toContain("421 ");
    } finally {
      child.kill("SIGKILL");
    }
  });

  it.skipIf(!opensslDa)("läuft weiter, wenn eine einzelne Verbindung scheitert (TLS, Abbruch)", async () => {
    const folder = await mkdtemp(join(tmpdir(), "belegt-smtp-"));
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", key, "-out", cert],
      { stdio: "ignore" },
    );
    const port = await freePort();
    const { child, log } = start(port, { SMTP_TLS_KEY: key, SMTP_TLS_CERT: cert });
    try {
      await listening(log, port);
      const before = log.length;
      const tls = connect(port, "127.0.0.1");
      tls.on("error", () => {});
      await once(tls, "data");
      tls.write("EHLO test\r\n");
      await once(tls, "data");
      tls.write("STARTTLS\r\n");
      await once(tls, "data");
      tls.write("das ist kein TLS\r\n".repeat(20));
      // Der Fehler der Verbindung kommt am Server an
      await vi.waitFor(() => expect(log.slice(before).join("")).toContain("SMTP-Journal: "), 10_000);
      tls.destroy();
      const aborted = connect(port, "127.0.0.1");
      aborted.on("error", () => {});
      await once(aborted, "data");
      aborted.write("EHLO te");
      aborted.resetAndDestroy();
      await new Promise((ok) => setTimeout(ok, 1_000));
      expect(await banner(port, "127.0.0.1")).toContain("Belegt SMTP-Journal");
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill("SIGKILL");
      await rm(folder, { recursive: true, force: true });
    }
  });
});
