import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aufnehmenEinmal } from "../dokumente/doppelt.ts";
import { einordnen } from "../einordnung/einordnung.ts";
import { beantragen, bestaetigen } from "../loeschung/loeschung.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { exportZ3 } from "./z3.ts";

describe.skipIf(!testDatenbankUrl)("Protokoll im Datenträger: Dokumente eines früheren Zeitraums", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());

  const document = async (name: string, entstanden: string) => {
    const { dokument } = await aufnehmenEinmal(t, {
      bytes: new TextEncoder().encode(name),
      dateiname: `${name}.txt`,
      quelle: "upload",
      akteur: "a",
    });
    await einordnen(t.db, dokument!.id, { art: "beleg", entstanden }, "a");
    return dokument!.id;
  };
  /** Tabelle und Aktion der Einträge im Protokoll, die ein Dokument nennen */
  const entries = async (id: string, period: { von: string; bis: string }, onlyPeriodDocuments: boolean) => {
    const stream = await exportZ3(t, period, { onlyPeriodDocuments });
    const zip = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()));
    return strFromU8(zip["protokoll.csv"]!)
      .split("\r\n")
      .filter((line) => line.includes(id))
      .map((line) => line.split(";"))
      .map(([, , , table, , action]) => `${table} ${action}`);
  };

  it.each([
    ["Inhaber", false],
    ["Prüfer", true],
  ])("nennt %s Eingang, Einordnung und Löschung, auch wenn sie nach dem Zeitraum geschahen", async (_, onlyPeriod) => {
    const [kept, deleted, other] = [
      await document(`bleibt ${onlyPeriod}`, "2016-04-04"),
      await document(`gelöscht ${onlyPeriod}`, "2016-03-03"),
      await document(`anderer Zeitraum ${onlyPeriod}`, "2015-03-03"),
    ];
    const request = await beantragen(t.db, t.speicher, deleted, "a");
    await bestaetigen(t.db, t.speicher, request.id, "b");
    const period = { von: "2016-01-01", bis: "2016-12-31" };
    const received = ["archivnummern INSERT", "dokumente INSERT", "einordnungen INSERT"];
    expect(await entries(kept, period, onlyPeriod)).toEqual(expect.arrayContaining(received));
    expect(await entries(deleted, period, onlyPeriod)).toEqual(
      expect.arrayContaining([...received, "loeschungen INSERT", "loeschungen UPDATE"]),
    );
    expect(await entries(other, period, onlyPeriod)).toEqual([]);
  });

  it("behält für alle außer Prüfern dazu, was im Zeitraum selbst geschah", async () => {
    const id = await document("heute eingegangen, altes Datum", "2015-06-06");
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    expect(await entries(id, { von: today, bis: today }, false)).toContain("dokumente INSERT");
    expect(await entries(id, { von: today, bis: today }, true)).toEqual([]);
  });
});
