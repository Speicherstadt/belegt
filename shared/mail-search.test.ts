import { describe, expect, it } from "vitest";
import { parseMailSearch } from "./mail-search.ts";

const NONE = { from: [], to: [], subject: [], attachment: false };

describe("Kürzel für Mails im Suchfeld", () => {
  it("liest von, an, betreff und anhang auf Deutsch und Englisch, der Rest bleibt Suchtext", () => {
    const mail = { from: ["mueller"], to: ["schmidt"], subject: ["Lager"], attachment: true };
    expect(parseMailSearch("Statik von:mueller an:schmidt betreff:Lager anhang:ja Beton")).toEqual({
      text: "Statik Beton",
      mail,
    });
    expect(parseMailSearch("FROM:mueller to:schmidt Subject:Lager attachment:YES")).toEqual({ text: "", mail });
  });

  it("nimmt Werte mit Leerzeichen in Anführungszeichen, auch solange das zweite noch fehlt", () => {
    expect(parseMailSearch('betreff:"Bauplan Lager" "zwei Wörter"')).toEqual({
      text: '"zwei Wörter"',
      mail: { ...NONE, subject: ["Bauplan Lager"] },
    });
    expect(parseMailSearch('betreff:"Bauplan La').mail.subject).toEqual(["Bauplan La"]);
  });

  it.each(["„Angebot Dach“", "“Angebot Dach”"])(
    "nimmt den Wert auch in typografischen Anführungszeichen: %s",
    (value) => {
      expect(parseMailSearch(`Beton betreff:${value} an:schmidt`)).toEqual({
        text: "Beton",
        mail: { ...NONE, subject: ["Angebot Dach"], to: ["schmidt"] },
      });
    },
  );

  it("behält typografische Anführungszeichen innerhalb von geraden", () => {
    expect(parseMailSearch('betreff:"Angebot „Dach“ neu"').mail.subject).toEqual(["Angebot „Dach“ neu"]);
  });

  it("sammelt mehrfach genannte Kürzel: alle gelten", () => {
    expect(parseMailSearch("an:schmidt an:weber").mail.to).toEqual(["schmidt", "weber"]);
  });

  it.each([
    "firma:mueller",
    "anhang:nein",
    "anhang:vielleicht",
    "von:",
    'von:""',
    "Rechnung an: Schmidt",
    '"Rechnung von:mueller"',
    "„Rechnung von:mueller“",
    "“Rechnung von:mueller”",
    "-„Rechnung von:mueller“",
    "-von:mueller",
    "http://von:mueller",
    "  zwei  Leerzeichen ",
  ])("lässt %j als Suchtext stehen", (search) => {
    expect(parseMailSearch(search)).toEqual({ text: search, mail: NONE });
  });
});
