import type { PdfReader } from "@speicherstadt/pdf";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aufnehmen } from "../dokumente/dokumente.ts";
import { retryStorageErrors } from "../speicher/original.ts";
import { type Abfragen, s3Speicher } from "../speicher/s3.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { fotoPdf } from "../test-pdf.ts";
import { inhalteErzeugen } from "./inhalt.ts";

/** Ein Ausfall des Speichers liegt nicht am Dokument: Der Text kommt, sobald der Speicher wieder antwortet */
describe.skipIf(!testDatenbankUrl)("Text bei ausgefallenem Speicher", { timeout: 30_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let ids: string[];
  let number = 0;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());
  beforeEach(async () => {
    await inhalteErzeugen(t, { ocr: false });
    ids = [];
    for (let i = 0; i < 3; i++) {
      const bytes = new TextEncoder().encode(`Quittung ${++number}`);
      const d = await aufnehmen(t, { bytes, dateiname: `q${number}.txt`, quelle: "upload", akteur: "system:test" });
      ids.push(d.id);
    }
  });
  const s3 = (request: Abfragen) => ({
    db: t.db,
    speicher: s3Speicher(
      {
        endpunkt: "http://s3.test",
        bucket: "archiv",
        region: "x",
        zugangId: "a",
        zugangGeheimnis: "b",
        pfadStil: true,
        sperreTage: 0,
      },
      request,
    ),
  });
  const errors = async () =>
    (await t.sql`select fehler from inhalte where dokument_id = any(${ids}) and fehler is not null`).map(
      (r) => r.fehler,
    );

  it.each<[string, Abfragen]>([
    ["antwortet mit 503", async () => new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 })],
    ["ist nicht erreichbar", () => Promise.reject(Object.assign(new Error("weg"), { code: "ConnectionRefused" }))],
  ])("S3 %s: kein Eintrag, danach werden alle gelesen", async (_name, request) => {
    expect(await inhalteErzeugen(s3(request), { ocr: false })).toEqual({
      gelesen: 0,
      fehler: 0,
      meldung: "Speicher nicht erreichbar",
    });
    expect(await errors()).toEqual([]);
    expect(await inhalteErzeugen(t, { ocr: false })).toEqual({ gelesen: 3, fehler: 0 });
  });

  it("gibt frei, was früher als Fehler von S3 am Dokument stand, und nichts anderes", async () => {
    await t.sql`insert into inhalte (dokument_id, fehler) values
      (${ids[0]!}, 'S3 Lesen: 503 SlowDown'), (${ids[1]!}, 'S3 Lesen: 500'), (${ids[2]!}, 'Nicht lesbar')`;
    await t.sql`insert into archivfassungen (dokument_id, fehler) values
      (${ids[0]!}, 'ENOSPC: no space left on device, write'), (${ids[1]!}, 'Archivfassung zu groß')`;
    expect(await retryStorageErrors(t.db)).toBe(3);
    expect(await t.sql`select fehler from archivfassungen`).toEqual([{ fehler: "Archivfassung zu groß" }]);
    expect(await inhalteErzeugen(t, { ocr: false })).toEqual({ gelesen: 2, fehler: 0 });
    expect(await errors()).toEqual(["Nicht lesbar"]);
    expect(await retryStorageErrors(t.db)).toBe(0);
  });

  it("meldet einen vollen Datenträger, ohne ihn am Dokument festzuhalten", async () => {
    await inhalteErzeugen(t, { ocr: false });
    const bytes = await fotoPdf({ text: "Voll" });
    const d = await aufnehmen(t, { bytes, dateiname: "voll.pdf", quelle: "upload", akteur: "system:test" });
    const full = () => Promise.reject(Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }));
    const leser = new Proxy({} as PdfReader, { get: () => full });
    expect(await inhalteErzeugen(t, { ocr: false, leser })).toEqual({
      gelesen: 0,
      fehler: 0,
      meldung: "ENOSPC: no space left on device",
    });
    expect(await t.sql`select 1 from inhalte where dokument_id = ${d.id}`).toHaveLength(0);
  });
});
