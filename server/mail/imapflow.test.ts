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
  /** Aufrufe vor jedem Inhalt, den der Server liefert; wirft er, ist die Verbindung weg */
  vorInhalt: (_uid: number) => {},
  /** Diese UID liefert er ohne Inhalt */
  ohneInhalt: 0,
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
        return { uidValidity: 7n, uidNext: 1 };
      },
      // „n:*“ liefert immer auch die letzte Mail (RFC 3501, 6.4.8)
      async *fetch(bereich: string, { source }: { source?: boolean }) {
        client.aufrufe.push(`${source ? "Inhalt" : "UIDs"} ${bereich}`);
        const [ab, bis] = bereich.split(":").map((x) => (x === "*" ? Number.POSITIVE_INFINITY : Number(x)));
        const letzte = Math.max(...client.mails.map((n) => n.uid));
        for (const mail of [...client.mails])
          if ((mail.uid >= ab! && mail.uid <= bis!) || (bereich.endsWith("*") && mail.uid === letzte))
            if (source) {
              client.vorInhalt(mail.uid);
              // Zwischen den Abfragen verschwunden
              if (client.mails.includes(mail)) yield mail.uid === client.ohneInhalt ? { uid: mail.uid } : mail;
            } else yield { uid: mail.uid };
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
  const holen = async (seit: number) => {
    const uids: number[] = [];
    for await (const n of (await imapOeffnen({ ...zugang, schreiben: false })).neue(seit)) uids.push(n.uid);
    return uids;
  };
  beforeEach(() => {
    client.aufrufe = [];
    client.vorInhalt = () => {};
    client.ohneInhalt = 0;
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
    expect(client.aufrufe).toEqual(["UIDs 3:*", "Inhalt 7:7", "UIDs 1:*", "Inhalt 1:7"]);
  });

  it("fragt den Inhalt in kleinen Blöcken an: Nach einem Abbruch überträgt der Server nicht das ganze Postfach", async () => {
    client.mails = Array.from({ length: 95 }, (_, i) => ({ uid: 2 * i + 1, source: Buffer.from(`Mail ${i}`) }));
    expect(await holen(0)).toEqual(client.mails.map((n) => n.uid));
    const inhalt = () => client.aufrufe.filter((a) => a.startsWith("Inhalt"));
    expect(inhalt()).toEqual(["Inhalt 1:39", "Inhalt 41:79", "Inhalt 81:119", "Inhalt 121:159", "Inhalt 161:189"]);
    client.aufrufe = [];
    for await (const _ of (await imapOeffnen({ ...zugang, schreiben: false })).neue(0)) break;
    expect(inhalt()).toEqual(["Inhalt 1:39"]);
  });

  describe("meldet jede Mail, die noch fehlt, bevor eine mit größerer UID kommt", () => {
    /** Je Eintrag: UID, dahinter ? für „fehlt noch“, - für „gibt es nicht mehr“ */
    const geliefert = async (uids: number[], luecken: number[] = []) => {
      client.aufrufe = [];
      client.mails = uids.map((uid) => ({ uid, source: Buffer.from(`Mail ${uid}`) }));
      const mails: string[] = [];
      const fehler = await (async () => {
        const postfach = await imapOeffnen({ ...zugang, schreiben: false });
        for await (const n of postfach.neue(Math.max(0, ...luecken), luecken)) {
          if (n.roh) expect(Buffer.from(n.roh).toString()).toBe(`Mail ${n.uid}`);
          mails.push(`${n.uid}${n.roh ? "" : n.weg ? "-" : "?"}`);
        }
      })().catch((err: Error) => err.message);
      return [mails.join(" "), fehler];
    };
    const inhalt = () => client.aufrufe.filter((a) => a.startsWith("Inhalt"));

    it("wenn der Server nicht nach UID sortiert (RFC 3501 verlangt es nicht), und überträgt jede einmal", async () => {
      expect(await geliefert([7, 2, 9])).toEqual(["2? 7 2 9", undefined]);
      expect(await geliefert([9, 7, 2])).toEqual(["2? 7? 9 7 2", undefined]);
      expect(inhalt()).toEqual(["Inhalt 2:9"]);
    });

    it("wenn sie zwischen den Abfragen verschwindet; danach zählt sie nicht mehr", async () => {
      client.vorInhalt = () => {
        client.mails = client.mails.filter((n) => n.uid !== 2);
      };
      expect(await geliefert([7, 2, 9])).toEqual(["2? 7 9 2-", undefined]);
    });

    it("wenn die Verbindung abbricht", async () => {
      client.vorInhalt = (uid) => {
        if (uid === 2) throw new Error("weg");
      };
      expect(await geliefert([7, 2, 9])).toEqual(["2? 7", "weg"]);
    });

    it("wenn der Server sie ohne Inhalt liefert; die übrigen überträgt er nicht noch einmal", async () => {
      client.ohneInhalt = 2;
      expect(await geliefert([2, 7, 9])).toEqual(["2? 7 9 2?", undefined]);
      expect(inhalt()).toEqual(["Inhalt 2:9", "Inhalt 2:2"]);
    });

    it("und fragt vorher Fehlendes noch einmal an", async () => {
      expect(await geliefert([2, 7], [2, 5])).toEqual(["2 5- 7", undefined]);
    });
  });
});
