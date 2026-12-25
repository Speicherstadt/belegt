import { describe, expect, it, vi } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { googleCompanyTest } from "./test-company.ts";

/* Was den Abruf über die Gmail API stört: Abbruch, Begrenzung, verfallener Verlauf, einzelne kaputte Mails */
describe.skipIf(!testDatenbankUrl)("Abruf über die Gmail API", () => {
  const c = googleCompanyTest();
  const { einrichten, verbinden, abrufen, anzahl } = c;
  const anna = "anna@firma.example";
  const geladen = () => c.google.stand.anfragen.filter((a) => a.includes("format=raw")).length;
  const vorbereiten = async (mails: number) => {
    await einrichten();
    await verbinden(anna, "alle");
    c.google.stand.anfragen.length = 0;
    return Array.from({ length: mails }, (_, i) => c.google.einliefern(anna, c.google.mailRoh(i + 1)));
  };

  it("macht nach einem Abbruch dort weiter, ohne etwas auszulassen oder noch einmal zu laden", async () => {
    await vorbereiten(5);
    const zahl = { n: 0 };
    // Die dritte Mail kommt nicht mehr an: Verbindung weg
    const abfragen = c.google.abfragen;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw") && ++zahl.n === 3)
        throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } });
      return abfragen(url, init);
    };
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 2, fehler: "Der Server ist nicht erreichbar" }]);
    c.google.abfragen = abfragen;
    c.google.einliefern(anna, c.google.mailRoh(6));
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 4, doppelt: 0, fehler: null }]);
    expect(geladen()).toBe(6);
  });

  it("wartet, wenn Google begrenzt, und gibt nach mehreren Versuchen mit klarer Meldung auf", async () => {
    await vorbereiten(1);
    c.google.stand.vorher.push(c.google.begrenzt(), c.google.begrenzt());
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
    expect(c.pausen).toHaveLength(2);
    expect(c.pausen[1]).toBeGreaterThan(c.pausen[0]!);
    c.google.stand.vorher.push(...Array.from({ length: 20 }, () => c.google.begrenzt()));
    const [r] = Object.values(await abrufen());
    expect(r!.fehler).toMatch(/begrenzt/);
  });

  it("liest die Liste neu, wenn Google den Verlauf nicht mehr kennt, und lädt nur, was fehlt", async () => {
    await vorbereiten(3);
    await abrufen();
    c.google.einliefern(anna, c.google.mailRoh(9));
    c.google.postfaecher.get(anna)!.abVerlauf = 10_000;
    c.google.stand.anfragen.length = 0;
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, doppelt: 0, fehler: null }]);
    expect(geladen()).toBe(1);
  });

  it("lässt wegen einer Mail, die Google nicht hergibt, die übrigen nicht aus und versucht sie wieder", async () => {
    const [, zweite] = await vorbereiten(3);
    c.google.stand.kaputt.add(zweite!);
    const [r] = Object.values(await abrufen());
    expect(r).toMatchObject({ neu: 2, fehler: expect.stringMatching(/^1 Mail/) });
    c.google.stand.kaputt.clear();
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
    expect(await anzahl("mails")).toBe(3);
  });

  it("überspringt, was zwischen Liste und Abholen gelöscht wurde", async () => {
    const [erste] = await vorbereiten(2);
    const abfragen = c.google.abfragen;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw")) c.google.postfaecher.get(anna)!.mails.delete(erste!);
      return abfragen(url, init);
    };
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
  });

  it("holt vor dem Ablauf ein neues Token, denn ein erster Abruf dauert länger als eine Stunde", async () => {
    await vorbereiten(3);
    const jetzt = vi.spyOn(Date, "now");
    const start = performance.timeOrigin + performance.now();
    const versatz = { ms: 0 };
    jetzt.mockImplementation(() => Math.floor(start + versatz.ms));
    const abfragen = c.google.abfragen;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw")) versatz.ms += 40 * 60_000;
      return abfragen(url, init);
    };
    c.google.stand.anfragen.length = 0;
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 3, fehler: null }]);
    expect(c.google.stand.anfragen.filter((a) => a.includes("/token")).length).toBeGreaterThan(1);
  });
});
