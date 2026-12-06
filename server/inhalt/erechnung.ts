import { tryParseEInvoiceXml } from "@speicherstadt/einvoice/read";
import { XMLValidator } from "fast-xml-parser";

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

const WURZEL_ELEMENT =
  /<(?:[a-zA-Z_][\w.-]*:)?(CrossIndustryInvoice|CrossIndustryDocument|Invoice|CreditNote)(?=[\s/>])/;

/** Erkennt eine unvollständige/fehlerhafte E-Rechnung am Wurzelelement, damit der KoSIT-Validator sie noch prüft */
function erkannteSyntax(xml: string): "cii" | "ubl" | null {
  const quelle = xml.replace(/^\uFEFF/, "");
  if (XMLValidator.validate(quelle) !== true) return null;
  const ohneKommentare = quelle.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
  const treffer = WURZEL_ELEMENT.exec(ohneKommentare.trimStart());
  if (treffer?.index !== 0) return null;
  return treffer[1] === "CrossIndustryInvoice" || treffer[1] === "CrossIndustryDocument" ? "cii" : "ubl";
}

/** Die E-Rechnung in einem XML-Dokument oder null, wenn es keine ist oder sich nicht lesen lässt */
export function eRechnungLesen(xml: string): ERechnung | null {
  // Keine DTDs / internen Entitäten zulassen (OWASP XXE): EN 16931 nutzt kein <!DOCTYPE>
  if (/<!DOCTYPE\b/i.test(xml)) return null;
  const r = tryParseEInvoiceXml(xml);
  if (!r.ok) {
    const syntax = erkannteSyntax(xml);
    return syntax
      ? {
          syntax,
          nummer: null,
          datum: null,
          typ: null,
          verkaeufer: null,
          kaeufer: null,
          bruttoCent: null,
          waehrung: null,
        }
      : null;
  }
  const inv = r.value;
  return {
    syntax: inv.syntax,
    nummer: text(inv.number),
    datum: inv.issueDate,
    typ: text(inv.typeCode),
    verkaeufer: text(inv.seller.name),
    kaeufer: text(inv.buyer?.name),
    // @speicherstadt/einvoice negiert Beträge bei Gutschriften; Belegt speichert den Rohwert aus BT-112
    bruttoCent: inv.isCreditNote ? -inv.gross || 0 : inv.gross,
    waehrung: text(inv.currency),
  };
}
