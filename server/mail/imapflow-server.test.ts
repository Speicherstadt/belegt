import net from "node:net";
import { imapOptions } from "@speicherstadt/mail/imap";
import { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkMailboxConnection,
  describePollError,
  REDACTED_REPLY_MESSAGE,
  sanitizeMailboxError,
} from "./check-connection.ts";
import { openImapMailbox } from "./imapflow.ts";
import type { OpenImapMailbox } from "./polling.ts";

/*
 * Echtes imapflow gegen einen lokalen TCP-Server:
 * 1) openImapMailbox erzwingt STARTTLS, sobald tls: false gesetzt ist (Angriffstest gegen Downgrade).
 * 2) Für die Prüfung der Geheimnis-Schwärzung (sanitizeMailboxError/describePollError) nutzt der Test einen lokalen Klartext-Client
 *    (security: "none"), damit der Server jeden Befehl mit NO und Befehlstext beantworten kann.
 */
const klartextOeffnen: OpenImapMailbox = async (connection) => {
  const client = new ImapFlow(
    imapOptions({
      host: connection.host,
      port: connection.port,
      security: "none",
      user: connection.username,
      ...(connection.accessToken ? { accessToken: connection.accessToken } : { password: connection.password }),
    }),
  );
  try {
    await client.connect();
    await client.mailboxOpen(connection.folder, { readOnly: !connection.writable });
  } catch (err) {
    client.close();
    throw err;
  }
  return {
    uidValidity: 1,
    async *messagesAfter() {},
    einzeln: async () => "weg",
    vorhandene: async () => [],
    async close() {
      await client.logout();
    },
  };
};

const echo = (s: net.Socket) => {
  sockets.add(s);
  s.write("* OK bereit\r\n");
  s.on("data", (d) => {
    const text = String(d);
    const tag = text.split(" ")[0];
    s.write(
      /CAPABILITY/.test(text) ? `* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n` : `${tag} NO bad cmd: ${text.trim()}\r\n`,
    );
  });
};

let server: net.Server | undefined;
const sockets = new Set<net.Socket>();
afterEach(() => {
  for (const s of sockets) s.destroy();
  server?.close();
});

const starten = async (verhalten: (s: net.Socket) => void) => {
  server = net.createServer(verhalten);
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  return (server.address() as net.AddressInfo).port;
};

/** Antwortet auf jeden Befehl außer CAPABILITY mit der Zeile, die antwort aus dem Befehlstext macht */
const antwortet =
  (antwort: (tag: string, text: string) => string, caps = "") =>
  (s: net.Socket) => {
    sockets.add(s);
    s.write("* OK bereit\r\n");
    s.on("data", (d) => {
      const text = String(d);
      const tag = text.split(" ")[0]!;
      s.write(/CAPABILITY/.test(text) ? `* CAPABILITY IMAP4rev1 ${caps}\r\n${tag} OK\r\n` : antwort(tag, text.trim()));
    });
  };

describe("Prüfung mit imapflow gegen einen lokalen Server", () => {
  it("Angriff: bricht bei fehlendem STARTTLS ab und sendet weder Passwort noch Access-Token im Klartext", async () => {
    const empfangen: string[] = [];
    const port = await starten((s) => {
      sockets.add(s);
      s.write("* OK bereit\r\n");
      s.on("data", (d) => {
        const text = String(d);
        empfangen.push(text);
        const tag = text.split(" ")[0]!;
        s.write(/CAPABILITY/.test(text) ? `* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n` : `${tag} NO\r\n`);
      });
    });
    const geheim = "super-geheimes-passwort-123";
    const token = "ya29.a0AfH6SMBx-geheimes-token";
    await expect(
      openImapMailbox({
        host: "127.0.0.1",
        port,
        tls: false,
        username: "anna@example.org",
        password: geheim,
        folder: "INBOX",
      }),
    ).rejects.toThrow();
    await expect(
      openImapMailbox({
        host: "127.0.0.1",
        port,
        tls: false,
        username: "anna@example.org",
        password: "",
        accessToken: token,
        folder: "INBOX",
      }),
    ).rejects.toThrow();
    const gesamt = empfangen.join("");
    expect(gesamt).not.toContain(geheim);
    expect(gesamt).not.toContain(token);
    expect(gesamt).not.toMatch(/\b(LOGIN|AUTHENTICATE)\b/i);
  });

  it("liefert ein Passwort mit Umlaut nicht in details, wenn der Server ohne Tag mit NO antwortet (latin1)", async () => {
    const port = await starten(antwortet((_, text) => `NO bad cmd: ${text}\r\n`));
    const passwort = "pässwört€x";
    const r = await checkMailboxConnection(
      { name: "x", host: "127.0.0.1", port, tls: false, benutzer: "u", passwort, ordner: "INBOX", art: "imap" },
      klartextOeffnen,
      { timeoutMs: 4000 },
    );
    expect(r).toMatchObject({ ok: false, details: REDACTED_REPLY_MESSAGE });
  });

  it.each(["u@example.org", "ab@example.org", "abc@example.org", "rechnung@gmail.com"])(
    "liefert das Access-Token nicht in der Meldung, wenn der Server die OAUTHBEARER-Zeile zurückgibt (%s)",
    async (benutzer) => {
      const port = await starten(
        antwortet((tag, text) => `${tag} NO bad cmd: ${text}\r\n`, "AUTH=OAUTHBEARER AUTH=XOAUTH2 SASL-IR"),
      );
      const token = "ya29.a0AfH6SMBx-realistisch_langes_Token_0123456789";
      const fehler = await klartextOeffnen({
        host: "127.0.0.1",
        port,
        tls: false,
        username: benutzer,
        password: "",
        accessToken: token,
        folder: "INBOX",
      }).catch((e: unknown) => e);
      expect(fehler).toBeInstanceOf(Error);
      // Die Zeile mit dem Token kommt tatsächlich zurück, nur eben kodiert
      expect(String((fehler as { responseText?: unknown }).responseText)).toContain("OAUTHBEARER");
      expect(describePollError(fehler, ["", token])).not.toContain("AUTHENTICATE");
      expect(sanitizeMailboxError(fehler, ["", token])).toBe(REDACTED_REPLY_MESSAGE);
    },
  );

  it('liefert das Passwort mit " und \\ nicht in details, auch wenn der Server den Befehl zurückgibt', async () => {
    server = net.createServer(echo);
    await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
    const { port } = server.address() as net.AddressInfo;
    const passwort = 'pa"ss\\wort';
    const r = await checkMailboxConnection(
      { name: "x", host: "127.0.0.1", port, tls: false, benutzer: "u", passwort, ordner: "INBOX", art: "imap" },
      klartextOeffnen,
      { timeoutMs: 4000 },
    );
    expect(r).toEqual({ ok: false, grund: "anmeldung", details: REDACTED_REPLY_MESSAGE });
  });
});
