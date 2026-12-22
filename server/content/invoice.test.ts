import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseInvoiceContent } from "./invoice.ts";

const fixture = (name: string) => readFileSync(new URL(`./examples/${name}`, import.meta.url), "utf8");

describe("E-Rechnung lesen", () => {
  it("liest die Kopfdaten einer CII-Rechnung (ZUGFeRD, Factur-X)", () => {
    expect(parseInvoiceContent(fixture("cii.xml"))).toEqual({
      syntax: "cii",
      nummer: "RE-2026-0042",
      datum: "2026-03-15",
      typ: "380",
      verkaeufer: "Muster & Co. KG",
      kaeufer: "Anna Beispiel",
      bruttoCent: 11900,
      waehrung: "EUR",
    });
  });

  it("liest die Kopfdaten einer UBL-Rechnung (XRechnung), Name aus PartyLegalEntity", () => {
    expect(parseInvoiceContent(fixture("ubl.xml"))).toEqual({
      syntax: "ubl",
      nummer: "2026/77",
      datum: "2026-04-02",
      typ: "380",
      verkaeufer: "Werkstatt Beispiel GmbH",
      kaeufer: "Stadt Musterstadt",
      bruttoCent: 119060,
      waehrung: "EUR",
    });
  });

  it("erkennt eine UBL-Gutschrift und CII-381 ohne Vorzeichenumkehr und lehnt anderes XML und Kaputtes ab", () => {
    const gutschrift = fixture("ubl.xml")
      .replaceAll("ubl:Invoice", "ubl:CreditNote")
      .replace(":Invoice-2", ":CreditNote-2")
      .replaceAll("InvoiceTypeCode", "CreditNoteTypeCode")
      .replace("CreditNoteTypeCode>380", "CreditNoteTypeCode>381");
    expect(parseInvoiceContent(gutschrift)).toMatchObject({
      syntax: "ubl",
      typ: "381",
      nummer: "2026/77",
      bruttoCent: 119060,
    });
    const ciiGutschrift = fixture("cii.xml")
      .replace("<ram:TypeCode>380</ram:TypeCode>", "<ram:TypeCode>381</ram:TypeCode>")
      .replace(
        "<ram:GrandTotalAmount>119.00</ram:GrandTotalAmount>",
        "<ram:GrandTotalAmount>-119.00</ram:GrandTotalAmount>",
      );
    expect(parseInvoiceContent(ciiGutschrift)).toMatchObject({ syntax: "cii", typ: "381", bruttoCent: -11900 });
    expect(parseInvoiceContent("<rss><channel/></rss>")).toBeNull();
    expect(parseInvoiceContent("<<kein xml")).toBeNull();
  });

  it("löst nur vordefinierte Entitäten und Zeichenreferenzen auf", () => {
    const xml = fixture("ubl.xml").replace(
      "Werkstatt Beispiel GmbH",
      "M&#252;ller &lt;Werkstatt&gt; &#x26; &quot;S&#246;hne&quot; &unbekannt;",
    );
    expect(parseInvoiceContent(xml)?.verkaeufer).toBe('Müller <Werkstatt> & "Söhne" &unbekannt;');
  });

  it("Angriff: lehnt XML mit interner DTD-Entität (<!DOCTYPE>) ab statt Entitäten aufzulösen", () => {
    const mitDtd = fixture("ubl.xml")
      .replace("<ubl:Invoice", '<!DOCTYPE Invoice [ <!ENTITY f "Scheinfirma GmbH"> ]>\n<ubl:Invoice')
      .replace("Werkstatt Beispiel GmbH", "&f;");
    expect(parseInvoiceContent(mitDtd)).toBeNull();
  });

  it("erkennt fehlerhafte oder unvollständige E-Rechnungen weiter für den KoSIT-Validator, ohne ungültige Daten", () => {
    const ubl = (tag: string) => `<Invoice><ID>1</ID><IssueDate>${tag}</IssueDate></Invoice>`;
    expect(parseInvoiceContent(ubl("2026-13-45"))).toMatchObject({ syntax: "ubl", datum: null });
    expect(parseInvoiceContent(ubl("2026-02-30"))).toMatchObject({ syntax: "ubl", datum: null });
    expect(parseInvoiceContent(fixture("ubl.xml").replace("2026-04-02", "2028-02-29"))?.datum).toBe("2028-02-29");
    const cii = `<CrossIndustryInvoice><ExchangedDocument><IssueDateTime><DateTimeString>20250229</DateTimeString></IssueDateTime></ExchangedDocument></CrossIndustryInvoice>`;
    expect(parseInvoiceContent(cii)).toMatchObject({ syntax: "cii", datum: null });
    const ohneNetto = fixture("ubl.xml").replace(/<cbc:TaxExclusiveAmount[^>]*>[^<]*<\/cbc:TaxExclusiveAmount>/, "");
    expect(parseInvoiceContent(ohneNetto)).toMatchObject({ syntax: "ubl" });
  });
});
