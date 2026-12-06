import { tryParseEInvoiceXml } from "@speicherstadt/einvoice/read";

/**
 * Liest die Kopfdaten einer E-Rechnung nach EN 16931 in ihren beiden Syntaxen: UN/CEFACT CII
 * (CrossIndustryInvoice, auch in ZUGFeRD und Factur-X) und OASIS UBL (Invoice, CreditNote; XRechnung). Nur was
 * Belegt für die Einordnung braucht; geprüft wird die Rechnung damit nicht. Beträge in ganzen Cent.
 */
export interface ERechnung {
  syntax: "cii" | "ubl";
  /** BT-1 */
  nummer: string | null;
  /** BT-2, JJJJ-MM-TT */
  datum: string | null;
  /** BT-3: 380 Rechnung, 381 Gutschrift, … */
  typ: string | null;
  /** BT-27 */
  verkaeufer: string | null;
  /** BT-44 */
  kaeufer: string | null;
  /** BT-112, Gesamtbetrag mit Umsatzsteuer, in Cent */
  bruttoCent: number | null;
  /** BT-5 */
  waehrung: string | null;
}

/**
 * Postgres nimmt U+0000 weder in text noch in jsonb, einzelne Surrogate nicht in jsonb; kaputte Schriften in PDFs und
 * Zeichenreferenzen liefern beides. Für Suche und Kopfdaten zählen diese Zeichen nicht.
 */
export const speicherbar = (t: string) =>
  t
    .replaceAll(String.fromCharCode(0), "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

const text = (wert: string | undefined): string | null => {
  const t = wert ? speicherbar(wert).trim() : "";
  return t ? t.slice(0, 300) : null;
};

/** Die E-Rechnung in einem XML-Dokument oder null, wenn es keine ist oder sich nicht lesen lässt */
export function eRechnungLesen(xml: string): ERechnung | null {
  const r = tryParseEInvoiceXml(xml);
  if (!r.ok) return null;
  const inv = r.value;
  return {
    syntax: inv.syntax,
    nummer: text(inv.number),
    datum: inv.issueDate,
    typ: text(inv.typeCode),
    verkaeufer: text(inv.seller.name),
    kaeufer: text(inv.buyer?.name),
    bruttoCent: inv.gross,
    waehrung: text(inv.currency),
  };
}
