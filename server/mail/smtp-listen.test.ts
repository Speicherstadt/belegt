import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testDatenbank, testDatenbankUrl } from "../test-db.ts";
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
  const start = (port: number) => {
    const { host, port: dbPort, user, pass, database } = sql.options;
    const url = `postgres://${user}:${pass}@${host[0]}:${dbPort[0]}/${database}`;
    const child = spawn("bun", [join(import.meta.dirname, "../smtp.ts")], {
      env: { ...process.env, DATABASE_URL: url, SMTP_PORT: String(port), DOCUMENTS_DIR: "/nonexistent" },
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

  it("nimmt Verbindungen an; ein belegter Port steht als solcher im Log", async () => {
    const port = await freePort();
    const first = start(port);
    const second: ReturnType<typeof start>[] = [];
    try {
      await vi.waitFor(() => expect(first.log.join("")).toContain("SMTP-Journal"), 20_000);
      await vi.waitFor(() => expect(first.log.join("")).toContain(`auf Port ${port}`), 5_000);
      expect(await banner(port, "127.0.0.1")).toContain("Belegt SMTP-Journal");
      const ipv6 = Object.values(networkInterfaces()).some((a) => a?.some((i) => i.address === "::1"));
      if (ipv6) expect(await banner(port, "::1")).toContain("Belegt SMTP-Journal");
      second.push(start(port));
      await vi.waitFor(() => expect(second[0]!.log.join("")).toContain("EADDRINUSE"), 20_000);
      expect(second[0]!.log.join("")).not.toContain(`auf Port ${port}`);
    } finally {
      for (const p of [first, ...second]) p.child.kill("SIGKILL");
    }
  });
});
