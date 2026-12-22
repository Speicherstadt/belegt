import { extractEmbeddedInvoiceXml, invoiceXml, readContent } from "./content.ts";
import { parseInvoiceContent } from "./invoice.ts";

/*
 * Liest eine Datei in einem eigenen Prozess (siehe readContentInWorker): Datei auf stdin, Typ und Modus als Argumente,
 * Ergebnis als JSON auf stdout. So hält eine Datei, an der das Lesen hängen bleibt, nur diesen Prozess auf. Modus „ocr“
 * liest mit Texterkennung, „xml“ nur das XML einer E-Rechnung (invoiceXmlInWorker), „erechnung“ nur die in ein PDF
 * eingebettete E-Rechnung; den Text eines PDFs holt readContentInWorker über den Leser für PDFs.
 */
const [mimeType = "", mode = ""] = process.argv.slice(2);
const bytes = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
async function readResult() {
  if (mode === "xml") return { xml: await invoiceXml(bytes, mimeType) };
  if (mode === "erechnung") {
    const xml = await extractEmbeddedInvoiceXml(bytes);
    return { erechnung: xml ? parseInvoiceContent(xml) : null };
  }
  return readContent(bytes, mimeType, { ocr: mode === "ocr" });
}
process.stdout.write(JSON.stringify(await readResult()));
