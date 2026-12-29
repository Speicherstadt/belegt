import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { PSTFile, PSTFolder, PSTMessage } from "pst-extractor";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { parseEml } from "./eml.ts";
import { importMail } from "./mail-import.ts";
import { folderItems, istPst, readPstMessages } from "./pst.ts";
import type { PstReading } from "./pst-process.ts";

// Die Beispieldatei, die pst-extractor mitbringt (öffentliche Enron-Daten); geprüft wird nur die Struktur
const PST_FIXTURE = new URL("../../node_modules/pst-extractor/example/testdata/enron.pst", import.meta.url);
const PST_WITH_PDF_FIXTURE = new URL(
  "../../node_modules/pst-extractor/example/testdata/pstextractortestpdf@outlook.com.ost",
  import.meta.url,
);
const WITH_SEARCH_FOLDER = new URL("pstextractortest@outlook.com.ost", PST_WITH_PDF_FIXTURE);
const fixturesAvailable = existsSync(PST_FIXTURE) && existsSync(PST_WITH_PDF_FIXTURE);

const read = (path: URL) => new Uint8Array(readFileSync(path));
const hashes = (mails: Iterable<Uint8Array>) =>
  [...mails].map((m) => createHash("sha256").update(m).digest("hex")).sort();

function findFolder(folder: PSTFolder, name: string): PSTFolder | undefined {
  if (folder.displayName === name) return folder;
  const subfolders = folder.hasSubfolders ? folder.getSubFolders() : [];
  return subfolders.map((f) => findFolder(f, name)).find(Boolean);
}

/** Ändert, was die Datei über die Einträge ihrer Ordner sagt */
function changeTree(change: (tree: ReturnType<PSTFile["getChildDescriptorTree"]>) => typeof tree) {
  const original = PSTFile.prototype.getChildDescriptorTree;
  return vi.spyOn(PSTFile.prototype, "getChildDescriptorTree").mockImplementation(function (this: PSTFile) {
    return change(new Map(original.call(this)));
  });
}

describe.skipIf(!fixturesAvailable)("Outlook-Datendatei (PST)", { timeout: 60_000 }, () => {
  it("erkennt eine PST und macht aus jeder Mail eine lesbare .eml mit Kopf, Text und Anhängen", async () => {
    const bytes = new Uint8Array(readFileSync(PST_FIXTURE));
    expect(istPst(bytes)).toBe(true);
    expect(istPst(new TextEncoder().encode("From: x\r\n"))).toBe(false);
    const mails = [...readPstMessages(bytes)];
    expect(mails.length).toBeGreaterThan(10);
    // Jede .eml ist lesbar; Betreff oder Absender fehlen nur, wo schon die Kopfzeilen im Original keine haben
    const parsed = await Promise.all(mails.map((raw) => parseEml(raw)));
    const withHeaders = parsed.filter((m) => m.subject || m.from?.address).length;
    expect(withHeaders / parsed.length).toBeGreaterThan(0.95);
    // Dieselbe PST ergibt dieselben .eml, Byte für Byte
    expect([...readPstMessages(bytes)].map((m) => Buffer.from(m).toString("base64"))).toEqual(
      mails.map((m) => Buffer.from(m).toString("base64")),
    );
  });

  it("liest die übrigen Mails, wenn sich eine nicht lesen lässt", () => {
    const bytes = new Uint8Array(readFileSync(PST_FIXTURE));
    const all = [...readPstMessages(bytes)];
    const calls = vi.spyOn(PSTMessage.prototype, "numberOfAttachments", "get").mockImplementationOnce(() => {
      throw new Error("beschädigt");
    });
    try {
      const unreadable = vi.fn();
      expect([...readPstMessages(bytes, unreadable)]).toHaveLength(all.length - 1);
      expect(unreadable).toHaveBeenCalledTimes(1);
    } finally {
      calls.mockRestore();
    }
  });

  it("meldet bei unversehrten Dateien nichts, auch mit Suchordnern und langem Kalender (OST)", () => {
    for (const path of [PST_FIXTURE, PST_WITH_PDF_FIXTURE, WITH_SEARCH_FOLDER]) {
      const unreadable = vi.fn();
      expect([...readPstMessages(new Uint8Array(readFileSync(path)), unreadable)].length).toBeGreaterThan(0);
      expect(unreadable).not.toHaveBeenCalled();
    }
  });

  it("liest jeden Eintrag eines langen Ordners genau einmal (OST)", () => {
    for (const path of [PST_WITH_PDF_FIXTURE, WITH_SEARCH_FOLDER]) {
      const unreadable = vi.fn();
      const pst = new PSTFile(Buffer.from(read(path)));
      const folder = findFolder(pst.getRootFolder(), "United States holidays")!;
      expect(folder.contentCount).toBe(160);
      const items = [...folderItems(pst, folder, unreadable)];
      expect(items).toHaveLength(160);
      expect(unreadable).not.toHaveBeenCalled();
      expect(new Set(items.map((m) => m.descriptorNodeId.toNumber())).size).toBe(160);
      expect(new Set(items.map((m) => m.messageClass))).toEqual(new Set(["IPM.Appointment"]));
      pst.close();
    }
  });

  it("übernimmt aus der Tabelle eines Ordners keinen Knoten, der keine Mail und kein anderer Eintrag ist (OST)", () => {
    const pst = new PSTFile(Buffer.from(read(WITH_SEARCH_FOLDER)));
    const root = pst.getRootFolder();
    const folder = findFolder(root, "United States holidays")!;
    const next = PSTFolder.prototype.getNextChild;
    const calls: number[] = [];
    vi.spyOn(PSTFolder.prototype, "getNextChild").mockImplementation(function (this: PSTFolder) {
      return calls.push(1) === 25 ? root : calls.length > 25 ? null : next.call(this);
    });
    try {
      const unreadable = vi.fn();
      const items = [...folderItems(pst, folder, unreadable)];
      expect(items).toHaveLength(160);
      expect(items).not.toContain(root);
      expect(unreadable).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      pst.close();
    }
  });

  it("zählt eine Mail aus einem anderen Ordner nicht als eigene, übernimmt sie aber", () => {
    const pst = new PSTFile(Buffer.from(read(PST_FIXTURE)));
    const all = (f: PSTFolder): PSTFolder[] => [f, ...(f.hasSubfolders ? f.getSubFolders().flatMap(all) : [])];
    const folders = all(pst.getRootFolder());
    const folder = folders.find((f) => f.contentCount === 47)!;
    const other = folders.find((f) => f.contentCount === 14)!.getNextChild() as PSTMessage;
    const next = PSTFolder.prototype.getNextChild;
    const replaced: number[] = [];
    const calls: number[] = [];
    vi.spyOn(PSTFolder.prototype, "getNextChild").mockImplementation(function (this: PSTFolder) {
      const item = next.call(this);
      if (calls.push(1) !== 5) return item;
      replaced.push(item.descriptorNodeId.toNumber());
      return other;
    });
    const items = () => {
      calls.length = 0;
      folder.moveChildCursorTo(0);
      const unreadable = vi.fn();
      const ids = [...folderItems(pst, folder, unreadable)].map((m) => m.descriptorNodeId.toNumber());
      return { ids, unread: unreadable.mock.calls.flat() };
    };
    try {
      // Das Verzeichnis nennt die verdrängte Mail noch: Sie kommt, und nichts fehlt
      const known = items();
      expect(known.ids).toHaveLength(48);
      expect(known.ids).toContain(replaced[0]);
      expect(known.ids).toContain(other.descriptorNodeId.toNumber());
      expect(known.unread).toEqual([]);
      // Es nennt sie nicht mehr: Sie fehlt, und das Ergebnis sagt es
      changeTree(
        (tree) => new Map([...tree].map(([id, n]) => [id, n.filter((x) => x.descriptorIdentifier !== replaced[0])])),
      );
      const lost = items();
      expect(lost.ids).toHaveLength(47);
      expect(lost.unread).toEqual([1]);
    } finally {
      vi.restoreAllMocks();
      pst.close();
    }
  });

  it("meldet nichts als nicht gelesen, wenn der Ordner zu einer Mail falsch oder unbekannt ist", () => {
    const lookup = PSTFile.prototype.getDescriptorIndexNode;
    const expected = [...readPstMessages(read(PST_FIXTURE))].length;
    for (const parent of [0, 0x7fffe2]) {
      const spy = vi.spyOn(PSTFile.prototype, "getDescriptorIndexNode").mockImplementation(function (
        this: PSTFile,
        id,
      ) {
        const node = lookup.call(this, id);
        return (id.toNumber() & 31) === 4
          ? Object.create(node, { parentDescriptorIndexIdentifier: { value: parent } })
          : node;
      });
      const unreadable = vi.fn();
      expect([...readPstMessages(read(PST_FIXTURE), unreadable)]).toHaveLength(expected);
      expect(unreadable).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("ergibt dieselben .eml, ob die Einträge aus der Tabelle des Ordners kommen oder aus dem Verzeichnis", () => {
    for (const [path, count] of [
      [PST_FIXTURE, 71],
      [PST_WITH_PDF_FIXTURE, 2],
      [WITH_SEARCH_FOLDER, 14],
    ] as const) {
      const fromTree = hashes(readPstMessages(read(path)));
      expect(fromTree).toHaveLength(count);
      changeTree(() => new Map());
      try {
        expect(hashes(readPstMessages(read(path)))).toEqual(fromTree);
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it("übernimmt keinen Eintrag, den der Ordner selbst nicht mitzählt, und meldet ihn", () => {
    const all = hashes(readPstMessages(read(PST_FIXTURE)));
    // Der größte Ordner bekommt einen Eintrag dazu, wie er nach dem Löschen übrig bleiben kann
    changeTree((tree) => {
      const other = [...tree.values()].find((nodes) => nodes.length === 14)![0]!;
      return new Map([...tree].map(([id, nodes]) => [id, nodes.length === 47 ? [...nodes, other] : nodes]));
    });
    try {
      const unreadable = vi.fn();
      expect(hashes(readPstMessages(read(PST_FIXTURE), unreadable))).toEqual(all);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("liest nach der Tabelle, wenn das Verzeichnis andere Einträge nennt", () => {
    const all = hashes(readPstMessages(read(PST_FIXTURE)));
    // Im größten Ordner steht im Verzeichnis ein fremder Eintrag, einmal bei gleicher Anzahl, einmal bei kleinerer
    for (const dropped of [1, 2]) {
      changeTree((tree) => {
        const other = [...tree.values()].find((nodes) => nodes.length === 14)![0]!;
        return new Map(
          [...tree].map(([id, nodes]) => [id, nodes.length === 47 ? [...nodes.slice(dropped), other] : nodes]),
        );
      });
      try {
        const unreadable = vi.fn();
        expect(hashes(readPstMessages(read(PST_FIXTURE), unreadable))).toEqual(all);
        expect(unreadable.mock.calls).toEqual([[1]]);
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it("zählt einen nur teilweise lesbaren Kalender nicht als fehlende Mails (OST)", () => {
    changeTree(() => new Map());
    try {
      const unreadable = vi.fn();
      expect([...readPstMessages(read(WITH_SEARCH_FOLDER), unreadable)]).toHaveLength(14);
      expect(unreadable).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("liest jeden Ordner einmal, auch wenn ihn die Datei mehrfach nennt", () => {
    const all = hashes(readPstMessages(read(PST_FIXTURE)));
    const list = PSTFolder.prototype.getSubFolders;
    vi.spyOn(PSTFolder.prototype, "getSubFolders").mockImplementation(function (this: PSTFolder) {
      const folders = list.call(this);
      return [...folders, ...folders, this];
    });
    try {
      expect(hashes(readPstMessages(read(PST_FIXTURE)))).toEqual(all);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("meldet die Mails eines Ordners, dessen Anzahl nicht stimmt oder nicht lesbar ist", () => {
    const all = [...readPstMessages(read(PST_FIXTURE))];
    const count = Object.getOwnPropertyDescriptor(PSTFolder.prototype, "contentCount")!.get!;
    const damaged = [
      () => 0,
      () => {
        throw new Error("beschädigt");
      },
    ];
    for (const value of damaged) {
      vi.spyOn(PSTFolder.prototype, "contentCount", "get").mockImplementation(function (this: PSTFolder) {
        return count.call(this) === 47 ? value() : count.call(this);
      });
      try {
        const unreadable = vi.fn();
        expect([...readPstMessages(read(PST_FIXTURE), unreadable)]).toHaveLength(all.length - 47);
        expect(unreadable).toHaveBeenCalledWith(47);
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it("zählt fehlende Mails auch, wenn die Art des Ordners nicht lesbar ist", () => {
    const all = [...readPstMessages(read(PST_FIXTURE))];
    vi.spyOn(PSTFolder.prototype, "containerClass", "get").mockImplementation(() => {
      throw new Error("beschädigt");
    });
    changeTree((tree) => new Map([...tree].map(([id, nodes]) => [id, nodes.length === 47 ? nodes.slice(1) : nodes])));
    vi.spyOn(PSTFolder.prototype, "getNextChild").mockReturnValue(null);
    try {
      const unreadable = vi.fn();
      expect([...readPstMessages(read(PST_FIXTURE), unreadable)]).toHaveLength(all.length - 1);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("ergänzt aus dem Verzeichnis, was die Tabelle nicht hergibt, und zählt den Rest", () => {
    const all = hashes(readPstMessages(read(PST_FIXTURE)));
    // Im größten Ordner fehlt ein Eintrag im Verzeichnis, und die Tabelle endet nach fünf
    const lost = 1;
    changeTree(
      (tree) => new Map([...tree].map(([id, nodes]) => [id, nodes.length === 47 ? nodes.slice(0, -lost) : nodes])),
    );
    const next = PSTFolder.prototype.getNextChild;
    const calls = new Map<PSTFolder, number>();
    vi.spyOn(PSTFolder.prototype, "getNextChild").mockImplementation(function (this: PSTFolder) {
      calls.set(this, (calls.get(this) ?? 0) + 1);
      return calls.get(this)! > 5 ? null : next.call(this);
    });
    try {
      const unreadable = vi.fn();
      const mails = hashes(readPstMessages(read(PST_FIXTURE), unreadable));
      expect(mails).toHaveLength(all.length - lost);
      expect(new Set(mails).size).toBe(new Set(all).size - lost);
      expect(unreadable.mock.calls).toEqual([[lost]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("findet Unterordner im Verzeichnis, wenn ihre Tabelle nicht lesbar ist, und meldet, was dort fehlt", () => {
    const all = hashes(readPstMessages(read(PST_FIXTURE)));
    const subfolders = vi.spyOn(PSTFolder.prototype, "getSubFolders").mockImplementation(() => {
      throw new Error("beschädigt");
    });
    try {
      const unreadable = vi.fn();
      expect(hashes(readPstMessages(read(PST_FIXTURE), unreadable))).toEqual(all);
      expect(unreadable).not.toHaveBeenCalled();
      subfolders.mockImplementation(() => []);
      expect([...readPstMessages(read(PST_FIXTURE), unreadable)]).toEqual([]);
      expect(unreadable).toHaveBeenCalled();
      unreadable.mockClear();
      subfolders.mockImplementation(() => {
        throw new Error("beschädigt");
      });
      changeTree(() => new Map());
      expect([...readPstMessages(read(PST_FIXTURE), unreadable)]).toEqual([]);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("zählt eine Mail, die sich schon beim Laden nicht lesen lässt", () => {
    const bytes = new Uint8Array(readFileSync(PST_FIXTURE));
    const intact = vi.fn();
    const all = [...readPstMessages(bytes, intact)];
    expect(intact).not.toHaveBeenCalled();
    const proto = PSTMessage.prototype as unknown as { loadDescriptor(node: { descriptorIdentifier: number }): void };
    const load = proto.loadDescriptor;
    const failed: number[] = [];
    vi.spyOn(proto, "loadDescriptor").mockImplementation(function (this: PSTMessage, node) {
      load.call(this, node);
      const mail = this.messageClass.startsWith("IPM.Note");
      if (mail && !failed.length) failed.push(node.descriptorIdentifier);
      if (failed.includes(node.descriptorIdentifier)) throw new Error("beschädigt");
    });
    try {
      const unreadable = vi.fn();
      expect([...readPstMessages(bytes, unreadable)]).toHaveLength(all.length - 1);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("liest die übrigen Einträge, wenn schon die Art eines Eintrags nicht lesbar ist", () => {
    const bytes = new Uint8Array(readFileSync(PST_FIXTURE));
    const all = [...readPstMessages(bytes)];
    vi.spyOn(PSTMessage.prototype, "messageClass", "get").mockImplementationOnce(() => {
      throw new Error("beschädigt");
    });
    try {
      const unreadable = vi.fn();
      expect([...readPstMessages(bytes, unreadable)].length).toBeGreaterThanOrEqual(all.length - 1);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("meldet eine Datei, deren Aufbau sich nicht lesen lässt, statt abzubrechen", () => {
    const unreadable = vi.fn();
    expect([...readPstMessages(new Uint8Array(readFileSync(PST_FIXTURE)).subarray(0, 2000), unreadable)]).toEqual([]);
    expect(unreadable).toHaveBeenCalled();
  });

  it("übernimmt Anhänge (OST mit PDF)", async () => {
    const mails = [...readPstMessages(new Uint8Array(readFileSync(PST_WITH_PDF_FIXTURE)))];
    const attachments = (await Promise.all(mails.map((r) => parseEml(r)))).flatMap((m) => m.attachments);
    const pdf = attachments.find((a) => a.fileName?.toLowerCase().endsWith(".pdf"));
    expect(pdf).toBeTruthy();
    expect(Buffer.from(pdf!.bytes).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe.skipIf(!fixturesAvailable || !testDatenbankUrl)("PST-Import gegen Postgres", { timeout: 120_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("legt die PST als Original ab und jede Mail daraus als eigenes Dokument, beim zweiten Mal nicht doppelt", async () => {
    const form = () => {
      const f = new FormData();
      f.append("datei", new File([readFileSync(PST_FIXTURE)], "postfach.pst"));
      return f;
    };
    const first = await (await t.anfrage("/api/mails", { method: "POST", body: form() }, cookie)).json();
    expect(first.neu.length).toBeGreaterThan(10);
    const pst = await (await t.anfrage(`/api/dokumente/${first.pst}`, {}, cookie)).json();
    expect(pst).toMatchObject({ dateiname: "postfach.pst", quelle: "upload" });
    const file = new Uint8Array(await (await t.anfrage(`/api/dokumente/${first.pst}/datei`, {}, cookie)).arrayBuffer());
    expect(Buffer.from(file).equals(readFileSync(PST_FIXTURE))).toBe(true);

    const second = await (await t.anfrage("/api/mails", { method: "POST", body: form() }, cookie)).json();
    expect(second.neu).toEqual([]);
    expect(second.doppelt.length).toBe(first.neu.length + first.doppelt.length);
  });

  it("holt beim erneuten Import nach, was beim ersten Mal gefehlt hat, und erkennt die übrigen als doppelt", async () => {
    // So endete die Liste bisher: Die Tabelle hört nach dem dritten Eintrag auf
    changeTree(() => new Map());
    const next = PSTFolder.prototype.getNextChild;
    const calls = new Map<PSTFolder, number>();
    vi.spyOn(PSTFolder.prototype, "getNextChild").mockImplementation(function (this: PSTFolder) {
      calls.set(this, (calls.get(this) ?? 0) + 1);
      return calls.get(this)! > 3 ? null : next.call(this);
    });
    // Im selben Prozess gelesen, sonst wirkten die Änderungen oben nicht
    async function* here(bytes: Uint8Array, { unlesbar }: PstReading) {
      yield* readPstMessages(bytes, unlesbar);
    }
    const file = read(WITH_SEARCH_FOLDER);
    const first = await importMail(t, file, "test", "postfach.ost", here).finally(() => vi.restoreAllMocks());
    expect(first.nichtGelesen).toBeGreaterThan(0);
    const second = await importMail(t, file, "test", "postfach.ost");
    expect(second.nichtGelesen ?? 0).toBe(0);
    expect(second.pst).toBe(first.pst);
    expect(second.neu.length).toBeGreaterThan(0);
    expect(second.neu.length + first.neu.length).toBe(14);
    expect([...second.doppelt].sort()).toEqual([...first.neu].sort());
  });
});
