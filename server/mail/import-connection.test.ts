import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { expect, it } from "vitest";

/*
 * Bun schließt eine Verbindung ohne Daten nach idleTimeout (Vorgabe 10 Sekunden). Ein Import kann länger dauern; darauf,
 * dass die Grenze nach dem Einlesen der Anfrage nicht mehr gilt, verlässt sich POST /api/mails. Der Test hält das fest,
 * mit kurzer Grenze: Wer langsam hochlädt, wird getrennt, wer auf das Ergebnis wartet, nicht.
 */
const SERVER = `const s = Bun.serve({ port: 0, idleTimeout: 1, fetch: async (req) => {
  await req.formData(); await Bun.sleep(8000); return new Response("fertig"); } });
  console.log(s.port);`;

it("trennt einen stockenden Upload, aber nicht, wer auf das Ergebnis wartet", { timeout: 40_000 }, async () => {
  const server = spawn("bun", ["-e", SERVER]);
  try {
    const port = Number(String((await once(server.stdout, "data"))[0]));
    const body = '--g\r\nContent-Disposition: form-data; name="a"\r\n\r\nb\r\n--g--\r\n';
    const answer = async (length: number) => {
      const socket = connect(port, "127.0.0.1");
      const received: string[] = [];
      socket.on("data", (d) => received.push(String(d)));
      socket.on("error", () => {});
      socket.write(
        `POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: multipart/form-data; boundary=g\r\nContent-Length: ${length}\r\n\r\n${body}`,
      );
      await once(socket, "close");
      return received.join("");
    };
    const [complete, stalled] = await Promise.all([answer(body.length), answer(body.length + 1000)]);
    expect(complete).toContain("fertig");
    expect(stalled).not.toContain("fertig");
  } finally {
    server.kill("SIGKILL");
  }
});
