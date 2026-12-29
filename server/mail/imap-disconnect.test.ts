import net from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { REASON_MESSAGES } from "./check-connection.ts";
import { openImapMailbox } from "./imapflow.ts";
import { type OpenImapMailbox, pollMailbox } from "./polling.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

/*
 * Echtes imapflow gegen einen lokalen Server, der mitten im Abruf wegfällt. imapflow meldet das zusätzlich als Ereignis
 * „error“; ohne Empfänger beendet es den ganzen Prozess. Der Test spricht ohne TLS und mit kurzer Zeitgrenze.
 */
const limits = vi.hoisted(() => ({ socketMs: 60_000 }));
vi.mock("@speicherstadt/mail/imap", async (original) => {
  const real = await original<typeof import("@speicherstadt/mail/imap")>();
  return {
    ...real,
    imapOptions: (access: Parameters<typeof real.imapOptions>[0]) => ({
      ...real.imapOptions({ ...access, security: "none" }),
      socketTimeout: limits.socketMs,
    }),
  };
});

type Ending = "reset" | "silent" | "none";

async function imapServer() {
  const state = { ending: "none" as Ending };
  const sockets = new Set<net.Socket>();
  const message = (n: number) => {
    const raw = Buffer.from(rawEmail(n, "abriss")).toString("latin1");
    return `* ${n} FETCH (UID ${n} BODY[] {${raw.length}}\r\n${raw})\r\n`;
  };
  const answer = (socket: net.Socket, line: string) => {
    const [tag, ...rest] = line.split(" ");
    const command = rest.join(" ");
    const reply = (text: string) => socket.write(`${text}${tag} OK\r\n`);
    if (/^CAPABILITY/i.test(command)) return reply("* CAPABILITY IMAP4rev1 UIDPLUS MOVE AUTH=PLAIN SASL-IR\r\n");
    if (/^LIST/i.test(command)) return reply('* LIST () "/" INBOX\r\n');
    if (/^(SELECT|EXAMINE)/i.test(command))
      return reply("* 2 EXISTS\r\n* FLAGS ()\r\n* OK [UIDVALIDITY 7] x\r\n* OK [UIDNEXT 3] x\r\n");
    if (/^UID FETCH/i.test(command)) {
      if (!/BODY/i.test(command)) return reply("* 1 FETCH (UID 1)\r\n* 2 FETCH (UID 2)\r\n");
      if (state.ending === "none") return reply(`${/ 2:/.test(command) ? "" : message(1)}${message(2)}`);
      socket.write(message(1));
      if (state.ending === "reset") setTimeout(() => socket.resetAndDestroy(), 100);
      return;
    }
    return reply("");
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.write("* OK bereit\r\n");
    const buffer = { text: "" };
    socket.on("data", (data) => {
      const lines = (buffer.text + String(data)).split("\r\n");
      buffer.text = lines.pop()!;
      for (const line of lines) answer(socket, line);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    state,
    port: (server.address() as net.AddressInfo).port,
    close() {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

describe.skipIf(!testDatenbankUrl)("Verbindung bricht beim Abruf ab", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let server: Awaited<ReturnType<typeof imapServer>>;
  let id: string;
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);
  const open: OpenImapMailbox = (access) => openImapMailbox({ ...access, host: "127.0.0.1", port: server.port });

  beforeAll(async () => {
    process.on("uncaughtExceptionMonitor", onUncaught);
    server = await imapServer();
    t = await testApp({ openMailbox: createTestMailboxes().openMailbox });
    const { cookie } = await t.registrieren("anna@example.org");
    const res = await t.anfrage(
      "/api/quellen",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Abriss", host: "imap.example.org", benutzer: "anna", passwort: "geheim-123" }),
      },
      cookie,
    );
    id = ((await res.json()) as { id: string }).id;
    await t.abrufeAbwarten(id);
    // Der erste Abruf ging an ein leeres Postfach mit eigener UIDVALIDITY
    await t.sql`update quellen set uid_validity = null, letzte_uid = 0 where id = ${id}`;
  });
  afterAll(async () => {
    process.off("uncaughtExceptionMonitor", onUncaught);
    server?.close();
    await t?.aufraeumen();
  });

  it.each(["reset", "silent"] as const)(
    "hält den Fehler am Postfach fest, gibt die Sperre frei und läuft weiter (%s)",
    async (ending) => {
      server.state.ending = ending;
      limits.socketMs = ending === "silent" ? 500 : 60_000;
      expect(await pollMailbox(t, t.schluessel, id, open)).toMatchObject({ fehler: REASON_MESSAGES.server });
      await new Promise((ok) => setTimeout(ok, 200));
      expect(uncaught).toEqual([]);
      const [source] = await t.sql`select letzter_fehler,
        (select count(*)::int from abruf_sperren where quelle_id = ${id}) as sperren from quellen where id = ${id}`;
      expect(source).toEqual({ letzter_fehler: REASON_MESSAGES.server, sperren: 0 });
    },
  );

  it("holt beim nächsten Abruf den Rest", async () => {
    server.state.ending = "none";
    limits.socketMs = 60_000;
    expect(await pollMailbox(t, t.schluessel, id, open)).toMatchObject({ fehler: null });
    const mails = await t.sql`select betreff from mails order by betreff`;
    expect(mails).toHaveLength(2);
  });
});
