import { eRechnungLesen } from "./erechnung.ts";
import { eingebettetesXml, eRechnungXml, lesen } from "./inhalt.ts";
import { istProgrammFehler } from "./ocr.ts";

/*
 * Liest eine Datei in einem eigenen Prozess (siehe lesenImKind): Datei auf stdin, Typ und Modus als Argumente,
 * Ergebnis als JSON auf stdout. So hält eine Datei, an der das Lesen hängen bleibt, nur diesen Prozess auf. Modus „ocr“
 * liest mit Texterkennung, „xml“ nur das XML einer E-Rechnung (eRechnungXmlImKind), „erechnung“ nur die in ein PDF
 * eingebettete E-Rechnung; den Text eines PDFs holt lesenImKind über den Leser für PDFs. Scheitert Tesseract, steht
 * statt des Ergebnisses {"fehler": "…"} auf stdout.
 */
const [mimeType = "", modus = ""] = process.argv.slice(2);
const bytes = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
async function ergebnis() {
  if (modus === "xml") return { xml: await eRechnungXml(bytes, mimeType) };
  if (modus === "erechnung") {
    const xml = await eingebettetesXml(bytes);
    return { erechnung: xml ? eRechnungLesen(xml) : null };
  }
  return lesen(bytes, mimeType, { ocr: modus === "ocr" });
}
const ausgabe = await ergebnis().catch((err: unknown) => {
  if (istProgrammFehler(err)) return { fehler: err.message };
  throw err;
});
process.stdout.write(JSON.stringify(ausgabe));
