import { randomBytes } from "node:crypto";
import { PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { srgbProfile } from "./icc.ts";

/*
 * Macht aus dem PDF, das Tesseract schreibt (je Seite das Bild und darüber der erkannte Text unsichtbar, Schrift
 * „GlyphLessFont“ eingebettet), ein PDF/A-2b (ISO 19005-2). Tesseract allein erfüllt es nicht: Es fehlen OutputIntent,
 * XMP-Metadaten und die Datei-ID, und vor „endstream“ fehlt das Zeilenende (veraPDF: 6.1.3, 6.1.7.1, 6.2.4.3, 6.6.2.1).
 * pdf-lib übernimmt die Seiten in ein neues Dokument, schreibt jeden Stream neu und ergänzt, was fehlt. Das reicht,
 * weil jede Seite nur Bilder in DeviceRGB oder DeviceGray (abgedeckt durch den sRGB-OutputIntent) und Text in
 * Darstellungsart 3 (unsichtbar) enthält; fremde PDF-Inhalte kommen nie hinein, Scans werden vorher gerastert.
 */

/** Programm in Producer und CreatorTool */
const PROGRAM = "Belegt";

/** Datum für XMP (ISO 8601, UTC); dieselbe Sekunde wie im Info-Verzeichnis, wie 6.6.3 es verlangt */
const xmpDate = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;

function xmp(now: Date): string {
  const date = xmpDate(now);
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
   <xmp:CreatorTool>${PROGRAM}</xmp:CreatorTool>
   <xmp:CreateDate>${date}</xmp:CreateDate>
   <xmp:ModifyDate>${date}</xmp:ModifyDate>
   <pdf:Producer>${PROGRAM}</pdf:Producer>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Das PDF von Tesseract als PDF/A-2b; jetzt für Erzeugungsdatum in Info und XMP */
export async function convertToPdfA(tesseractPdf: Uint8Array, now = new Date()): Promise<Uint8Array> {
  const source = await PDFDocument.load(tesseractPdf, { updateMetadata: false });
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (const page of await pdf.copyPages(source, source.getPageIndices())) pdf.addPage(page);

  // Sekunden genügen; XMP und Info müssen gleich sein
  const timestamp = new Date(Math.floor(now.getTime() / 1000) * 1000);
  pdf.setProducer(PROGRAM);
  pdf.setCreator(PROGRAM);
  pdf.setCreationDate(timestamp);
  pdf.setModificationDate(timestamp);

  const { context, catalog } = pdf;
  // Metadaten ungefiltert, damit sie auch ohne PDF-Leser lesbar bleiben
  const metadata = context.stream(new TextEncoder().encode(xmp(timestamp)), { Type: "Metadata", Subtype: "XML" });
  catalog.set(PDFName.of("Metadata"), context.register(metadata));

  const profile = context.flateStream(srgbProfile(), { N: 3 });
  const intent = context.obj({
    Type: "OutputIntent",
    S: "GTS_PDFA1",
    OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1"),
    Info: PDFString.of("sRGB IEC61966-2.1"),
    DestOutputProfile: context.register(profile),
  });
  catalog.set(PDFName.of("OutputIntents"), context.obj([intent]));

  // Datei-ID (6.1.3): zweimal derselbe Zufallswert, die Datei wird nie fortgeschrieben
  const id = PDFHexString.of(randomBytes(16).toString("hex"));
  context.trailerInfo.ID = context.obj([id, id]);
  return pdf.save();
}
