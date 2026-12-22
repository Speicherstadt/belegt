import { tryParseEInvoiceXml } from "@speicherstadt/einvoice/read";
import { XMLValidator } from "fast-xml-parser";
import type { EInvoice } from "../../shared/api/documents.ts";

/**
 * Liest die Kopfdaten einer E-Rechnung nach EN 16931 in ihren beiden Syntaxen: UN/CEFACT CII
 * (CrossIndustryInvoice, auch in ZUGFeRD und Factur-X) und OASIS UBL (Invoice, CreditNote; XRechnung). Nur was
 * Belegt für die Einordnung braucht; geprüft wird die Rechnung damit nicht. Beträge in ganzen Cent.
 */
/**
 * Postgres nimmt U+0000 weder in text noch in jsonb, einzelne Surrogate nicht in jsonb; kaputte Schriften in PDFs und
 * Zeichenreferenzen liefern beides. Für Suche und Kopfdaten zählen diese Zeichen nicht.
 */
export const sanitizeStoredText = (t: string) =>
  t
    .replaceAll(String.fromCharCode(0), "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

const text = (value: string | undefined): string | null => {
  const t = value ? sanitizeStoredText(value).trim() : "";
  return t ? t.slice(0, 300) : null;
};

const ROOT_ELEMENT = /<(?:[a-zA-Z_][\w.-]*:)?(CrossIndustryInvoice|CrossIndustryDocument|Invoice|CreditNote)(?=[\s/>])/;

/** Erkennt eine unvollständige/fehlerhafte E-Rechnung am Wurzelelement, damit der KoSIT-Validator sie noch prüft */
function detectInvoiceSyntax(xml: string): "cii" | "ubl" | null {
  const source = xml.replace(/^\uFEFF/, "");
  if (XMLValidator.validate(source) !== true) return null;
  const withoutMarkup = source.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
  const match = ROOT_ELEMENT.exec(withoutMarkup.trimStart());
  if (match?.index !== 0) return null;
  return match[1] === "CrossIndustryInvoice" || match[1] === "CrossIndustryDocument" ? "cii" : "ubl";
}

/** Die E-Rechnung in einem XML-Dokument oder null, wenn es keine ist oder sich nicht lesen lässt */
export function parseInvoiceContent(xml: string): EInvoice | null {
  // Keine DTDs / internen Entitäten zulassen (OWASP XXE): EN 16931 nutzt kein <!DOCTYPE>
  if (/<!DOCTYPE\b/i.test(xml)) return null;
  const r = tryParseEInvoiceXml(xml);
  if (!r.ok) {
    const syntax = detectInvoiceSyntax(xml);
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
