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
  geoeffnet: [] as unknown[],
  mails: [] as { uid: number; source: Buffer }[],
};

vi.mock("imapflow", () => ({
  // biome-ignore lint/complexity/useArrowFunction: imapflow.ts ruft new ImapFlow(), eine Pfeilfunktion ist kein Konstruktor
  ImapFlow: vi.fn(function (opts: Record<string, unknown>) {
    client.optionen.push(opts);
    return {
      get capabilities() {
        return client.capabilities;
      },
      on: () => {},
      connect: async () => {},
      logout: async () => {},
      close: () => client.aufrufe.push("close"),
      mailboxOpen: async (pfad: string, { readOnly }: { readOnly: boolean }) => {
        client.geoeffnet.push([pfad, readOnly]);
        if (client.oeffnenFehler) throw new Error("Command failed");
        return { uidValidity: 7n, uidNext: 1 };
      },
      // „n:*“ liefert immer auch die letzte Mail (RFC 3501, 6.4.8)
      async *fetch(bereich: string, { source }: { source?: boolean }) {
        client.aufrufe.push(`${source ? "Inhalt" : "UIDs"} ${bereich}`);
        const ab = Number(bereich.split(":")[0]);
        for (const [i, mail] of client.mails.entries())
          if (mail.uid >= ab || i === client.mails.length - 1) yield source ? mail : { uid: mail.uid };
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
        { path: "INBOX", name: "INBOX", parent: [], flags: new Set() },
        { path: "Ablage", name: "Ablage", specialUse: "\\Trash", parent: [], flags: new Set(["\\Trash"]) },
        { path: "[Gmail]/Papierkorb", name: "Papierkorb", parent: [], flags: new Set() },
        { path: "Gelöschte Elemente", name: "Gelöschte Elemente", parent: [], flags: new Set() },
        { path: "Archiv", name: "Archiv", specialUse: "\\Archive", parent: [], flags: new Set() },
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

  it("nennt für „alle Ordner“ die ohne Papierkorb und öffnet sie nur lesend", async () => {
    const { alleOrdner } = await openImapMailbox({ ...connection, writable: false });
    expect((await alleOrdner!.auflisten()).filter((o) => !o.ausgenommen).map((o) => o.pfad)).toEqual([
      "INBOX",
      "Archiv",
    ]);
    expect(await alleOrdner!.oeffnen("Archiv")).toEqual({ uidValidity: 7 });
    expect(client.geoeffnet.at(-1)).toEqual(["Archiv", true]);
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
    await expect(mailbox.editor!.loeschen(5)).rejects.toThrow(/UIDPLUS/);
    expect(client.aufrufe).toEqual([]);
  });

  it("verschiebt ohne MOVE und ohne UIDPLUS nicht (COPY und EXPUNGE)", async () => {
    client.capabilities = new Map([["IMAP4rev1", true]]);
    const mailbox = await openImapMailbox(connection);
    await expect(mailbox.editor!.verschieben(5, "Archiv")).rejects.toThrow(/UIDPLUS/);
    expect(client.aufrufe).toEqual([]);
  });

  it("löscht und verschiebt mit UIDPLUS über die UID; mit MOVE auch ohne UIDPLUS", async () => {
    client.capabilities = new Map([["UIDPLUS", true]]);
    const mailbox = await openImapMailbox(connection);
    await mailbox.editor!.loeschen(5);
    await mailbox.editor!.verschieben(6, "Archiv");
    client.capabilities = new Map([["MOVE", true]]);
    await mailbox.editor!.verschieben(7, "Archiv");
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

describe("imapflow: neue Mails", () => {
  const holen = async (seit: number) => {
    const uids: number[] = [];
    for await (const message of (await openImapMailbox({ ...connection, writable: false })).messagesAfter(seit))
      uids.push(message.uid);
    return uids;
  };
  beforeEach(() => {
    client.aufrufe = [];
    client.mails = [1, 2, 7].map((uid) => ({ uid, source: Buffer.from(`Mail ${uid}`) }));
  });

  it("überträgt keinen Inhalt, wenn der Ordner seit dem letzten Abruf keine neue Mail hat", async () => {
    expect(await holen(7)).toEqual([]);
    client.mails = [];
    expect(await holen(0)).toEqual([]);
    expect(client.aufrufe).toEqual(["UIDs 8:*", "UIDs 1:*"]);
  });

  // Der nachgebaute Server nennt immer UIDNEXT 1
  it("holt neue Mails, auch wenn der Server ein falsches UIDNEXT nennt", async () => {
    expect(await holen(2)).toEqual([7]);
    expect(await holen(0)).toEqual([1, 2, 7]);
    expect(client.aufrufe).toEqual(["UIDs 3:*", "Inhalt 3:*", "UIDs 1:*", "Inhalt 1:*"]);
  });
});
