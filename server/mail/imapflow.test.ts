import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Löschen und Verschieben über imapflow: Ohne UIDPLUS (RFC 4315) schickt imapflow ein einfaches EXPUNGE, das alle als
 * \Deleted markierten Mails im Ordner entfernt, auch solche, die nie im Archiv waren (imapflow
 * dist/esm/commands/expunge.js; ohne MOVE emuliert commands/move.js das Verschieben mit COPY und messageDelete).
 */
const client = {
  capabilities: new Map<string, boolean | number>(),
  aufrufe: [] as string[],
  optionen: [] as Record<string, unknown>[],
  /** Der Ordner lässt sich nicht öffnen (etwa NONEXISTENT) */
  oeffnenFehler: false,
};

vi.mock("imapflow", () => ({
  // biome-ignore lint/complexity/useArrowFunction: imapflow.ts ruft new ImapFlow(), eine Pfeilfunktion ist kein Konstruktor
  ImapFlow: vi.fn(function (opts: Record<string, unknown>) {
    client.optionen.push(opts);
    return {
      get capabilities() {
        return client.capabilities;
      },
      connect: async () => {},
      logout: async () => {},
      close: () => client.aufrufe.push("close"),
      mailboxOpen: async () => {
        if (client.oeffnenFehler) throw new Error("Command failed");
        return { uidValidity: 7n };
      },
      messageDelete: async (range: string) => {
        client.aufrufe.push(`delete ${range}`);
        return true;
      },
      messageMove: async (range: string, ziel: string) => {
        client.aufrufe.push(`move ${range} ${ziel}`);
        return { path: "INBOX", destination: ziel };
      },
      messageFlagsAdd: async () => true,
      list: async () => [
        { path: "INBOX", name: "INBOX" },
        { path: "Ablage", name: "Ablage", specialUse: "\\Trash" },
        { path: "[Gmail]/Papierkorb", name: "Papierkorb" },
        { path: "Gelöschte Elemente", name: "Gelöschte Elemente" },
        { path: "Archiv", name: "Archiv", specialUse: "\\Archive" },
      ],
    };
  }),
}));

const { openImapMailbox } = await import("./imapflow.ts");

const connection = {
  host: "imap.example.org",
  port: 993,
  tls: true,
  username: "anna@example.org",
  password: "geheim",
  folder: "INBOX",
  writable: true,
};

describe("imapflow: Löschen und Verschieben nur über die UID", () => {
  beforeEach(() => {
    client.aufrufe = [];
    client.optionen = [];
  });

  it("gibt TLS, STARTTLS-Pflicht und OAuth-Token korrekt an ImapFlow weiter", async () => {
    await openImapMailbox(connection);
    expect(client.optionen.at(-1)).toMatchObject({
      secure: true,
      auth: { user: "anna@example.org", pass: "geheim" },
    });
    expect(client.optionen.at(-1)).not.toHaveProperty("doSTARTTLS");

    await openImapMailbox({ ...connection, port: 143, tls: false });
    expect(client.optionen.at(-1)).toMatchObject({
      secure: false,
      doSTARTTLS: true,
      auth: { user: "anna@example.org", pass: "geheim" },
    });

    await openImapMailbox({ ...connection, password: "", accessToken: "tok-123" });
    expect(client.optionen.at(-1)).toMatchObject({
      secure: true,
      auth: { user: "anna@example.org", accessToken: "tok-123" },
    });
  });

  it("löscht ohne UIDPLUS nicht, weil EXPUNGE auch andere als gelöscht markierte Mails entfernen würde", async () => {
    client.capabilities = new Map([["IMAP4rev1", true]]);
    const mailbox = await openImapMailbox(connection);
    await expect(mailbox.editor!.delete(5)).rejects.toThrow(/UIDPLUS/);
    expect(client.aufrufe).toEqual([]);
  });

  it("verschiebt ohne MOVE und ohne UIDPLUS nicht (COPY und EXPUNGE)", async () => {
    client.capabilities = new Map([["IMAP4rev1", true]]);
    const mailbox = await openImapMailbox(connection);
    await expect(mailbox.editor!.move(5, "Archiv")).rejects.toThrow(/UIDPLUS/);
    expect(client.aufrufe).toEqual([]);
  });

  it("löscht und verschiebt mit UIDPLUS über die UID; mit MOVE auch ohne UIDPLUS", async () => {
    client.capabilities = new Map([["UIDPLUS", true]]);
    const mailbox = await openImapMailbox(connection);
    await mailbox.editor!.delete(5);
    await mailbox.editor!.move(6, "Archiv");
    client.capabilities = new Map([["MOVE", true]]);
    await mailbox.editor!.move(7, "Archiv");
    expect(client.aufrufe).toEqual(["delete 5", "move 6 Archiv", "move 7 Archiv"]);
  });

  it("schließt die Verbindung, wenn sich der Ordner nicht öffnen lässt", async () => {
    client.oeffnenFehler = true;
    await expect(openImapMailbox(connection)).rejects.toThrow("Command failed");
    client.oeffnenFehler = false;
    expect(client.aufrufe).toEqual(["close"]);
  });

  it("erkennt den Papierkorb an SPECIAL-USE \\Trash (RFC 6154) und an gängigen Namen", async () => {
    const mailbox = await openImapMailbox(connection);
    expect(await mailbox.folder!()).toEqual([
      { id: "INBOX", pfad: "INBOX", papierkorb: false },
      { id: "Ablage", pfad: "Ablage", papierkorb: true },
      { id: "[Gmail]/Papierkorb", pfad: "[Gmail]/Papierkorb", papierkorb: true },
      { id: "Gelöschte Elemente", pfad: "Gelöschte Elemente", papierkorb: true },
      { id: "Archiv", pfad: "Archiv", papierkorb: false },
    ]);
  });
});
