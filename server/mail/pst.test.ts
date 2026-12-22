import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { parseEml } from "./eml.ts";
import { isPst, readPstMessages } from "./pst.ts";

// Die Beispieldatei, die pst-extractor mitbringt (öffentliche Enron-Daten); geprüft wird nur die Struktur
const PST_FIXTURE = new URL("../../node_modules/pst-extractor/example/testdata/enron.pst", import.meta.url);
const PST_WITH_PDF_FIXTURE = new URL(
  "../../node_modules/pst-extractor/example/testdata/pstextractortestpdf@outlook.com.ost",
  import.meta.url,
);
const fixturesAvailable = existsSync(PST_FIXTURE) && existsSync(PST_WITH_PDF_FIXTURE);

describe.skipIf(!fixturesAvailable)("Outlook-Datendatei (PST)", { timeout: 60_000 }, () => {
  it("erkennt eine PST und macht aus jeder Mail eine lesbare .eml mit Kopf, Text und Anhängen", async () => {
    const bytes = new Uint8Array(readFileSync(PST_FIXTURE));
    expect(isPst(bytes)).toBe(true);
    expect(isPst(new TextEncoder().encode("From: x\r\n"))).toBe(false);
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
});
