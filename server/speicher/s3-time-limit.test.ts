import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { afterEach, describe, expect, it } from "vitest";
import { isUnavailable } from "../unavailable.ts";
import { s3Speicher } from "./s3.ts";

const BYTES = new TextEncoder().encode("%PDF-1.7");
const SHA256 = sha256Of(BYTES);
const LIMIT_MS = 150;
const VERSIONS = "<ListVersionsResult><Version><Key>KEY</Key><VersionId>1</VersionId></Version></ListVersionsResult>";

describe("Zeitgrenze für kurze Anfragen an S3", { timeout: 5000 }, () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  async function storage(answer: (req: IncomingMessage, res: ServerResponse) => unknown) {
    const server = createServer((req, res) => {
      req.resume().on("end", () => answer(req, res));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    stops.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const config = {
      endpunkt: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      region: "test",
      bucket: "archiv",
      zugangId: "a",
      zugangGeheimnis: "b",
      pfadStil: true,
      sperreTage: 0,
      shortLimitMs: LIMIT_MS,
    };
    return s3Speicher(config);
  }
  const key = async () => (await storage(() => {})).pfad(SHA256).replace("s3://archiv/", "");
  const isDown = (err: unknown) => isUnavailable(err) && err.message === "Speicher nicht erreichbar";

  it("gibt beim Nachsehen, Auflisten, Löschen und Sperren auf, auch mitten in der Antwort", async () => {
    const silent = await storage(() => {});
    await expect(silent.speichern(BYTES)).rejects.toSatisfy(isDown);
    await expect(silent.entfernen(SHA256)).rejects.toSatisfy(isDown);
    await expect(silent.sperren(SHA256, new Date())).rejects.toSatisfy(isDown);
    const halfList = await storage((_req, res) => res.write("<ListVersionsResult>"));
    await expect(halfList.entfernen(SHA256)).rejects.toSatisfy(isDown);
    const list = VERSIONS.replace("KEY", await key());
    const silentDelete = await storage((req, res) => req.method === "GET" && res.end(list));
    await expect(silentDelete.entfernen(SHA256)).rejects.toSatisfy(isDown);
  });

  it("lässt Inhalten beim Laden und Hochladen Zeit", async () => {
    const slow = await storage((req, res) => {
      if (req.method === "HEAD") return res.writeHead(404).end();
      return setTimeout(() => res.end(req.method === "GET" ? BYTES : ""), LIMIT_MS * 3);
    });
    expect(await slow.speichern(BYTES)).toBe(SHA256);
    expect(new Uint8Array(await slow.laden(SHA256))).toEqual(BYTES);
  });
});
