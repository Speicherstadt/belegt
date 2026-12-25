import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aufnehmenEinmal } from "../dokumente/doppelt.ts";
import { beantragen, bestaetigen } from "../loeschung/loeschung.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { einordnen, sperreAnlegen, sperreAufheben } from "./einordnung.ts";

/*
 * Eine Sperre gilt für jeden Tag, den je eine Einordnung des Dokuments als Entstehung nannte: Umdatieren nimmt es nicht
 * aus dem Zeitraum (Trigger auf loeschungen, Listen und Zahlen).
 */
describe.skipIf(!testDatenbankUrl)("Sperre nach einer Datumsänderung", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  let n = 0;
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  const document = async (...days: string[]) => {
    const { dokument } = await aufnehmenEinmal(t, {
      bytes: new TextEncoder().encode(`Umdatiert ${++n}`),
      dateiname: `u${n}.txt`,
      quelle: "upload",
      akteur: "a",
    });
    for (const entstanden of days) await einordnen(t.db, dokument!.id, { art: "beleg", entstanden }, "a");
    return dokument!.id;
  };
  const get = async (path: string) => (await t.anfrage(path, {}, cookie)).json();
  /** Was Archiv, Fristen und Startseite über gesperrte und löschbare Dokumente sagen */
  const shown = async () => {
    const [list, overview, start] = [
      await get("/api/dokumente?gruppe=loeschbar"),
      await get("/api/fristen/uebersicht"),
      await get("/api/start"),
    ];
    return {
      deletable: list.map((d: { id: string }) => d.id).sort(),
      counts: [overview.gesperrt, overview.loeschbar],
      start: start.sperren.dokumente,
    };
  };
  const hold = (year: string) =>
    sperreAnlegen(t.db, { grund: `Prüfung ${year}`, von: `${year}-01-01`, bis: `${year}-12-31` }, "a");

  it("hält ein umdatiertes Dokument, bis jede einzelne Sperre über einem seiner Tage aufgehoben ist", async () => {
    const moved = await document("2012-05-05", "2010-05-05", "2011-05-05");
    const free = await document("2011-05-05");
    const request = await beantragen(t.db, t.speicher, moved, "a");
    const holds = [await hold("2012"), await hold("2010")];
    for (const h of holds) {
      expect(await shown()).toEqual({ deletable: [free], counts: [1, 1], start: 1 });
      const earlier = /lag früher in einem gesperrten Zeitraum.*Sperre aufgehoben/;
      await expect(bestaetigen(t.db, t.speicher, request.id, "b")).rejects.toMatchObject({
        cause: { message: expect.stringMatching(earlier) },
      });
      await sperreAufheben(t.db, h.id, "a");
    }
    expect(await shown()).toEqual({ deletable: [free, moved].sort(), counts: [0, 2], start: 0 });
    expect(await bestaetigen(t.db, t.speicher, request.id, "b")).toMatchObject({ bestaetigtVon: "b" });
  });

  it("nennt für ein Dokument, das jetzt im Zeitraum liegt, die Sperre selbst", async () => {
    const id = await document("2011-05-05", "2013-05-05");
    const h = await hold("2013");
    await expect(beantragen(t.db, t.speicher, id, "a")).rejects.toMatchObject({
      cause: { message: "Das Dokument liegt unter einer Sperre" },
    });
    await sperreAufheben(t.db, h.id, "a");
  });
});
