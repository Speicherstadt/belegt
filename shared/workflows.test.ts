import { describe, expect, it } from "vitest";
import { conditionsMet, type DocumentAttributes, needsText } from "./workflows.ts";

const TAG = "11111111-1111-4111-8111-111111111111";
const TYP = "22222222-2222-4222-8222-222222222222";

const pdf: DocumentAttributes = {
  quelle: "upload",
  dateiname: "Rechnung-Strom.pdf",
  mimeType: "application/pdf",
  mail: null,
  text: "Stadtwerke Beispiel, Rechnung Nr. 42",
  tags: [TAG],
  dokumenttyp: null,
  herkunft: "nutzer:anna@example.org",
};
const anhang: DocumentAttributes = {
  ...pdf,
  quelle: "mail",
  mail: { absender: "rechnung@kunden.telekom.de", betreff: "Ihre Rechnung November", anhangTypen: ["application/pdf"] },
  tags: [],
  herkunft: "system:imap:Büro",
};

describe("Bedingungen eines Workflows", () => {
  it("ohne Bedingung trifft er jedes Dokument", () => {
    expect(conditionsMet({}, pdf)).toBe(true);
  });

  it("Quelle, Dateiname, Mime-Typ mit Stern, Tag und Dokumenttyp", () => {
    expect(conditionsMet({ quellen: ["upload", "ordner"] }, pdf)).toBe(true);
    expect(conditionsMet({ quellen: ["mail"] }, pdf)).toBe(false);
    expect(conditionsMet({ dateinameEnthaelt: "strom" }, pdf)).toBe(true);
    expect(conditionsMet({ dateinameEnthaelt: "gas" }, pdf)).toBe(false);
    expect(conditionsMet({ mimeTyp: "application/pdf" }, pdf)).toBe(true);
    expect(conditionsMet({ mimeTyp: "image/*" }, pdf)).toBe(false);
    expect(conditionsMet({ mimeTyp: "application/*" }, pdf)).toBe(true);
    expect(conditionsMet({ tags: [TAG] }, pdf)).toBe(true);
    expect(conditionsMet({ tags: [TAG, TYP] }, pdf)).toBe(false);
    expect(conditionsMet({ dokumenttyp: "ohne" }, pdf)).toBe(true);
    expect(conditionsMet({ dokumenttyp: TYP }, pdf)).toBe(false);
    expect(conditionsMet({ dokumenttyp: TYP }, { ...pdf, dokumenttyp: TYP })).toBe(true);
    expect(conditionsMet({ dokumenttyp: "ohne" }, { ...pdf, dokumenttyp: TYP })).toBe(false);
  });

  it("Text ohne Groß- und Kleinschreibung; ohne gelesenen Text trifft er nicht", () => {
    expect(conditionsMet({ textEnthaelt: "stadtwerke" }, pdf)).toBe(true);
    expect(conditionsMet({ textEnthaelt: "Telekom" }, pdf)).toBe(false);
    expect(conditionsMet({ textEnthaelt: "Stadtwerke" }, { ...pdf, text: null })).toBe(false);
    expect(needsText({ textEnthaelt: "x" })).toBe(true);
    expect(needsText({ textEnthaelt: "  ", dateinameEnthaelt: "x" })).toBe(false);
  });

  it("Absender, Domain, Betreff und Anhangtyp wie bei den Regeln, auch für den Anhang einer Mail", () => {
    expect(conditionsMet({ domain: "telekom.de" }, anhang)).toBe(true);
    expect(conditionsMet({ domain: "telekom.com" }, anhang)).toBe(false);
    expect(conditionsMet({ absender: "Rechnung@Kunden.Telekom.de" }, anhang)).toBe(true);
    expect(conditionsMet({ betreffEnthaelt: "rechnung", anhangTyp: "application/pdf" }, anhang)).toBe(true);
    // Ohne Mail ist der Dateiname der Betreff
    expect(conditionsMet({ betreffEnthaelt: "strom" }, pdf)).toBe(true);
    expect(conditionsMet({ domain: "telekom.de" }, pdf)).toBe(false);
  });

  it("Postfach und Unterordner aus der Herkunft", () => {
    expect(conditionsMet({ postfach: "büro" }, anhang)).toBe(true);
    expect(conditionsMet({ postfach: "Privat" }, anhang)).toBe(false);
    expect(conditionsMet({ postfach: "Büro" }, pdf)).toBe(false);
    expect(conditionsMet({ postfach: "Büro" }, { ...anhang, herkunft: "system:jmap:Büro" })).toBe(true);
    const ordner = { ...pdf, quelle: "ordner", herkunft: "system:ordner:Steuer/2026" };
    expect(conditionsMet({ unterordner: "Steuer" }, ordner)).toBe(true);
    expect(conditionsMet({ unterordner: "steuer/2026/" }, ordner)).toBe(true);
    expect(conditionsMet({ unterordner: "Steu" }, ordner)).toBe(false);
    expect(conditionsMet({ unterordner: "Steuer" }, { ...ordner, herkunft: "system:ordner" })).toBe(false);
    expect(conditionsMet({ unterordner: "Steuer" }, pdf)).toBe(false);
  });

  it("alle gesetzten Bedingungen müssen zutreffen", () => {
    expect(conditionsMet({ quellen: ["mail"], domain: "telekom.de", postfach: "Büro" }, anhang)).toBe(true);
    expect(conditionsMet({ quellen: ["mail"], domain: "telekom.de", postfach: "Privat" }, anhang)).toBe(false);
  });
});
