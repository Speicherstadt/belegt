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
  /** UIDNEXT beim Öffnen; undefined: Der Server nennt es nicht */
  uidNext: undefined as number | undefined,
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
      connect: async () => {},
      logout: async () => {},
      close: () => client.aufrufe.push("close"),
      mailboxOpen: async (pfad: string, { readOnly }: { readOnly: boolean }) => {
        client.geoeffnet.push([pfad, readOnly]);
        if (client.oeffnenFehler) throw new Error("Command failed");
        return { uidValidity: 7n, ...(client.uidNext === undefined ? {} : { uidNext: client.uidNext }) };
      },
      // „n:*“ liefert immer auch die letzte Mail (RFC 3501, 6.4.8)
      async *fetch(bereich: string) {
        client.aufrufe.push(`fetch ${bereich}`);
        const ab = Number(bereich.split(":")[0]);
        for (const [i, mail] of client.mails.entries()) if (mail.uid >= ab || i === client.mails.length - 1) yield mail;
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

const { imapOeffnen } = await import("./imapflow.ts");

const zugang = {
  host: "imap.example.org",
  port: 993,
  tls: true,
  benutzer: "anna@example.org",
  passwort: "geheim",
  ordner: "INBOX",
  schreiben: true,
};

describe("imapflow: Löschen und Verschieben nur über die UID", () => {
  beforeEach(() => {
    client.aufrufe = [];
    client.optionen = [];
  });

  it("nennt für „alle Ordner“ die ohne Papierkorb und öffnet sie nur lesend", async () => {
    const { alleOrdner } = await imapOeffnen({ ...zugang, schreiben: false });
    expect((await alleOrdner!.auflisten()).filter((o) => !o.ausgenommen).map((o) => o.pfad)).toEqual([
      "INBOX",
      "Archiv",
    ]);
    expect(await alleOrdner!.oeffnen("Archiv")).toEqual({ uidValidity: 7 });
    expect(client.geoeffnet.at(-1)).toEqual(["Archiv", true]);
  });

  it("gibt TLS, STARTTLS-Pflicht und OAuth-Token korrekt an ImapFlow weiter", async () => {
    await imapOeffnen(zugang);
    expect(client.optionen.at(-1)).toMatchObject({
      secure: true,
      auth: { user: "anna@example.org", pass: "geheim" },
    });
    expect(client.optionen.at(-1)).not.toHaveProperty("doSTARTTLS");

    await imapOeffnen({ ...zugang, port: 143, tls: false });
    expect(client.optionen.at(-1)).toMatchObject({
      secure: false,
      doSTARTTLS: true,
      auth: { user: "anna@example.org", pass: "geheim" },
    });

    await imapOeffnen({ ...zugang, passwort: "", accessToken: "tok-123" });
    expect(client.optionen.at(-1)).toMatchObject({
      secure: true,
      auth: { user: "anna@example.org", accessToken: "tok-123" },
    });
  });

  it("löscht ohne UIDPLUS nicht, weil EXPUNGE auch andere als gelöscht markierte Mails entfernen würde", async () => {
    client.capabilities = new Map([["IMAP4rev1", true]]);
    const postfach = await imapOeffnen(zugang);
    await expect(postfach.bearbeiten!.loeschen(5)).rejects.toThrow(/UIDPLUS/);
    expect(client.aufrufe).toEqual([]);
  });

  it("verschiebt ohne MOVE und ohne UIDPLUS nicht (COPY und EXPUNGE)", async () => {
    client.capabilities = new Map([["IMAP4rev1", true]]);
    const postfach = await imapOeffnen(zugang);
    await expect(postfach.bearbeiten!.verschieben(5, "Archiv")).rejects.toThrow(/UIDPLUS/);
    expect(client.aufrufe).toEqual([]);
  });

  it("löscht und verschiebt mit UIDPLUS über die UID; mit MOVE auch ohne UIDPLUS", async () => {
    client.capabilities = new Map([["UIDPLUS", true]]);
    const postfach = await imapOeffnen(zugang);
    await postfach.bearbeiten!.loeschen(5);
    await postfach.bearbeiten!.verschieben(6, "Archiv");
    client.capabilities = new Map([["MOVE", true]]);
    await postfach.bearbeiten!.verschieben(7, "Archiv");
    expect(client.aufrufe).toEqual(["delete 5", "move 6 Archiv", "move 7 Archiv"]);
  });

  it("schließt die Verbindung, wenn sich der Ordner nicht öffnen lässt", async () => {
    client.oeffnenFehler = true;
    await expect(imapOeffnen(zugang)).rejects.toThrow("Command failed");
    client.oeffnenFehler = false;
    expect(client.aufrufe).toEqual(["close"]);
  });

  it("erkennt den Papierkorb an SPECIAL-USE \\Trash (RFC 6154) und an gängigen Namen", async () => {
    const postfach = await imapOeffnen(zugang);
    expect(await postfach.ordner!()).toEqual([
      { id: "INBOX", pfad: "INBOX", papierkorb: false },
      { id: "Ablage", pfad: "Ablage", papierkorb: true },
      { id: "[Gmail]/Papierkorb", pfad: "[Gmail]/Papierkorb", papierkorb: true },
      { id: "Gelöschte Elemente", pfad: "Gelöschte Elemente", papierkorb: true },
      { id: "Archiv", pfad: "Archiv", papierkorb: false },
    ]);
  });
});

describe("imapflow: neue Mails", () => {
  const holen = async (postfach: Awaited<ReturnType<typeof imapOeffnen>>, seit: number) => {
    const uids: number[] = [];
    for await (const n of postfach.neue(seit)) uids.push(n.uid);
    return uids;
  };
  beforeEach(() => {
    client.aufrufe = [];
    client.mails = [1, 2, 3].map((uid) => ({ uid, source: Buffer.from(`Mail ${uid}`) }));
    client.uidNext = 4;
  });

  it("überträgt nichts, wenn der Ordner seit dem letzten Abruf keine neue Mail hat", async () => {
    const postfach = await imapOeffnen({ ...zugang, schreiben: false });
    expect(await holen(postfach, 3)).toEqual([]);
    client.uidNext = 1;
    client.mails = [];
    await postfach.alleOrdner!.oeffnen("Leer");
    expect(await holen(postfach, 0)).toEqual([]);
    expect(client.aufrufe).toEqual([]);
  });

  it("richtet sich nach dem zuletzt geöffneten Ordner und holt nach neuer Nummerierung alles", async () => {
    const postfach = await imapOeffnen({ ...zugang, schreiben: false });
    client.uidNext = 9;
    client.mails.push({ uid: 8, source: Buffer.from("Mail 8") });
    await postfach.alleOrdner!.oeffnen("Archiv");
    expect(await holen(postfach, 3)).toEqual([8]);
    expect(await holen(postfach, 0)).toEqual([1, 2, 3, 8]);
  });

  it("verliert keine Mail, die nach dem Öffnen ankommt: Der nächste Abruf holt sie", async () => {
    const postfach = await imapOeffnen({ ...zugang, schreiben: false });
    client.mails.push({ uid: 4, source: Buffer.from("Mail 4") });
    expect(await holen(postfach, 3)).toEqual([]);
    client.uidNext = 5;
    expect(await holen(await imapOeffnen({ ...zugang, schreiben: false }), 3)).toEqual([4]);
  });

  it.each([undefined, 0])("fragt nach, wenn der Server UIDNEXT nicht nennt (%s)", async (uidNext) => {
    client.uidNext = uidNext;
    const postfach = await imapOeffnen({ ...zugang, schreiben: false });
    expect(await holen(postfach, 3)).toEqual([]);
    expect(await holen(postfach, 2)).toEqual([3]);
    expect(client.aufrufe).toEqual(["fetch 4:*", "fetch 3:*"]);
  });
});
