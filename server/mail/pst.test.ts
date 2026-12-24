import { existsSync, readFileSync } from "node:fs";
import { PSTMessage } from "pst-extractor";
import { PSTUtil } from "pst-extractor/dist/PSTUtil.class.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { emlLesen } from "./eml.ts";
import { istPst, pstMails } from "./pst.ts";

// Die Beispieldatei, die pst-extractor mitbringt (öffentliche Enron-Daten); geprüft wird nur die Struktur
const BEISPIEL = new URL("../../node_modules/pst-extractor/example/testdata/enron.pst", import.meta.url);
const MIT_PDF = new URL(
  "../../node_modules/pst-extractor/example/testdata/pstextractortestpdf@outlook.com.ost",
  import.meta.url,
);
const da = existsSync(BEISPIEL) && existsSync(MIT_PDF);

describe.skipIf(!da)("Outlook-Datendatei (PST)", { timeout: 60_000 }, () => {
  it("erkennt eine PST und macht aus jeder Mail eine lesbare .eml mit Kopf, Text und Anhängen", async () => {
    const bytes = new Uint8Array(readFileSync(BEISPIEL));
    expect(istPst(bytes)).toBe(true);
    expect(istPst(new TextEncoder().encode("From: x\r\n"))).toBe(false);
    const mails = [...pstMails(bytes)];
    expect(mails.length).toBeGreaterThan(10);
    // Jede .eml ist lesbar; Betreff oder Absender fehlen nur, wo schon die Kopfzeilen im Original keine haben
    const gelesen = await Promise.all(mails.map((roh) => emlLesen(roh)));
    const mitKopf = gelesen.filter((m) => m.betreff || m.von?.adresse).length;
    expect(mitKopf / gelesen.length).toBeGreaterThan(0.95);
    // Dieselbe PST ergibt dieselben .eml, Byte für Byte
    expect([...pstMails(bytes)].map((m) => Buffer.from(m).toString("base64"))).toEqual(
      mails.map((m) => Buffer.from(m).toString("base64")),
    );
  });

  it("liest die übrigen Mails, wenn sich eine nicht lesen lässt", () => {
    const bytes = new Uint8Array(readFileSync(BEISPIEL));
    const all = [...pstMails(bytes)];
    const calls = vi.spyOn(PSTMessage.prototype, "numberOfAttachments", "get").mockImplementationOnce(() => {
      throw new Error("beschädigt");
    });
    try {
      const unreadable = vi.fn();
      expect([...pstMails(bytes, unreadable)]).toHaveLength(all.length - 1);
      expect(unreadable).toHaveBeenCalledTimes(1);
    } finally {
      calls.mockRestore();
    }
  });

  it("meldet bei unversehrten Dateien nichts, auch mit Suchordnern und langem Kalender (OST)", () => {
    const withSearchFolder = new URL("pstextractortest@outlook.com.ost", MIT_PDF);
    for (const path of [BEISPIEL, MIT_PDF, withSearchFolder]) {
      const unreadable = vi.fn();
      expect([...pstMails(new Uint8Array(readFileSync(path)), unreadable)].length).toBeGreaterThan(0);
      expect(unreadable).not.toHaveBeenCalled();
    }
  });

  it("zählt eine Mail, die sich schon beim Laden nicht lesen lässt", () => {
    const bytes = new Uint8Array(readFileSync(BEISPIEL));
    const intact = vi.fn();
    const all = [...pstMails(bytes, intact)];
    expect(intact).not.toHaveBeenCalled();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const failed: PSTMessage[] = [];
    const load = PSTUtil.detectAndLoadPSTObject.bind(PSTUtil);
    vi.spyOn(PSTUtil, "detectAndLoadPSTObject").mockImplementation((...args: Parameters<typeof load>) => {
      const item = load(...args);
      if (item instanceof PSTMessage && item.messageClass.startsWith("IPM.Note") && !failed.length) {
        failed.push(item);
        throw new Error("beschädigt");
      }
      return item;
    });
    try {
      const unreadable = vi.fn();
      expect([...pstMails(bytes, unreadable)]).toHaveLength(all.length - 1);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("liest die übrigen Einträge, wenn schon die Art eines Eintrags nicht lesbar ist", () => {
    const bytes = new Uint8Array(readFileSync(BEISPIEL));
    const all = [...pstMails(bytes)];
    vi.spyOn(PSTMessage.prototype, "messageClass", "get").mockImplementationOnce(() => {
      throw new Error("beschädigt");
    });
    try {
      const unreadable = vi.fn();
      expect([...pstMails(bytes, unreadable)].length).toBeGreaterThanOrEqual(all.length - 1);
      expect(unreadable.mock.calls).toEqual([[1]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("meldet eine Datei, deren Aufbau sich nicht lesen lässt, statt abzubrechen", () => {
    const unreadable = vi.fn();
    expect([...pstMails(new Uint8Array(readFileSync(BEISPIEL)).subarray(0, 2000), unreadable)]).toEqual([]);
    expect(unreadable).toHaveBeenCalled();
  });

  it("übernimmt Anhänge (OST mit PDF)", async () => {
    const mails = [...pstMails(new Uint8Array(readFileSync(MIT_PDF)))];
    const anhaenge = (await Promise.all(mails.map((r) => emlLesen(r)))).flatMap((m) => m.anhaenge);
    const pdf = anhaenge.find((a) => a.dateiname?.toLowerCase().endsWith(".pdf"));
    expect(pdf).toBeTruthy();
    expect(Buffer.from(pdf!.bytes).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe.skipIf(!da || !testDatenbankUrl)("PST-Import gegen Postgres", { timeout: 120_000 }, () => {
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
      f.append("datei", new File([readFileSync(BEISPIEL)], "postfach.pst"));
      return f;
    };
    const erst = await (await t.anfrage("/api/mails", { method: "POST", body: form() }, cookie)).json();
    expect(erst.neu.length).toBeGreaterThan(10);
    const pst = await (await t.anfrage(`/api/dokumente/${erst.pst}`, {}, cookie)).json();
    expect(pst).toMatchObject({ dateiname: "postfach.pst", quelle: "upload" });
    const datei = new Uint8Array(await (await t.anfrage(`/api/dokumente/${erst.pst}/datei`, {}, cookie)).arrayBuffer());
    expect(Buffer.from(datei).equals(readFileSync(BEISPIEL))).toBe(true);

    const zweit = await (await t.anfrage("/api/mails", { method: "POST", body: form() }, cookie)).json();
    expect(zweit.neu).toEqual([]);
    expect(zweit.doppelt.length).toBe(erst.neu.length + erst.doppelt.length);
  });
});
