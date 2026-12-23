import { createDeflate } from "node:zlib";
import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  type PDFRef,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  StandardFonts,
} from "pdf-lib";

/*
 * Für Tests (Vitest und Playwright): PDFs, wie sie von außen kommen können und die pdf-lib von Haus aus nicht baut:
 * ein Foto, eines, an dem jeder Leser ewig rechnet, eines, das sich zu hunderten MiB entpackt, und eines mit Passwort.
 * Nur pdf-lib, kein Leser.
 */

/**
 * Ein PDF mit einer Seite voller Rauschen (breite × hoehe Punkt, ein Bildpunkt je Punkt), wie ein Foto oder ein Scan
 * in Farbe: Der Leser rastert so eine Seite als JPEG. Mit text steht er schwarz auf fast weißem Rauschen, wie auf
 * gescanntem Papier. Das Rauschen ist immer dasselbe.
 */
export async function photoPdf({ width = 400, height = 300, text = "", fontSize = 32 } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pixel = new Uint8Array(width * height * 3);
  // Linearer Kongruenzgenerator (Numerical Recipes), damit der Test keinen Zufall braucht
  let state = 42;
  for (let i = 0; i < pixel.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    pixel[i] = text ? 240 + (state >>> 28) : state >>> 24;
  }
  const image = doc.context.register(
    doc.context.stream(pixel, {
      Type: "XObject",
      Subtype: "Image",
      Width: width,
      Height: height,
      ColorSpace: "DeviceRGB",
      BitsPerComponent: 8,
    }),
  );
  const page = doc.addPage([width, height]);
  const name = page.node.newXObject("Foto", image);
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(width, 0, 0, height, 0, 0),
    drawObject(name),
    popGraphicsState(),
  );
  if (text)
    page.drawText(text, { x: 40, y: height / 2, size: fontSize, font: await doc.embedFont(StandardFonts.Helvetica) });
  return doc.save();
}

/**
 * Ein PDF von wenigen hundert Bytes, an dem jeder Leser ewig rechnet: zehn Formulare, von denen jedes das nächste
 * zehnmal zeichnet, zusammen zehn Milliarden Rechtecke. Für Tests der Zeitgrenze.
 */
export async function bombPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const form = (content: string, next?: PDFRef) =>
    doc.context.register(
      doc.context.stream(content, {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 600, 800],
        Resources: { XObject: next ? { F: next } : {} },
      }),
    );
  const outer = Array.from({ length: 9 }).reduce<PDFRef>(
    (next) => form("/F Do ".repeat(10), next),
    form("0 0 600 800 re f"),
  );
  const page = doc.addPage([600, 800]);
  page.pushOperators(drawObject(page.node.newXObject("F", outer)));
  return doc.save();
}

/** Deflate über einen Text aus anfang, mib MiB des Buchstabens A und ende, ohne ihn je ganz im Speicher zu halten */
function deflated(start: string, mib: number, end: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const packer = createDeflate({ level: 1 });
    const chunks: Buffer[] = [];
    packer.on("data", (chunk: Buffer) => chunks.push(chunk));
    packer.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    packer.on("error", reject);
    packer.write(start);
    const block = Buffer.alloc(1024 * 1024, "A");
    for (let i = 0; i < mib; i++) packer.write(block);
    packer.end(end);
  });
}

/**
 * Ein PDF von wenigen MB, das beim Lesen hunderte MiB braucht: Der Inhalt der Seite ist gepackt und besteht aus einem
 * einzigen Wort von mib MiB (Dekompressionsbombe). Für Tests der Speichergrenze.
 */
export async function memoryPdf(mib = 400): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  const fontName = page.node.newFontDictionary("F", (await doc.embedFont(StandardFonts.Helvetica)).ref);
  const content = await deflated(`BT ${fontName} 12 Tf 50 700 Td (`, mib, ") Tj ET");
  page.node.addContentStream(doc.context.register(doc.context.stream(content, { Filter: "FlateDecode" })));
  return doc.save();
}

/**
 * Ein PDF, das ein Passwort verlangt: Standardverschlüsselung (PDF 1.7, 7.6.3) mit Einträgen O und U, zu denen das
 * leere Passwort nicht passt. Ein Leser fragt dann nach dem Passwort, statt den Inhalt zu zeigen.
 */
export async function passwordPdf(marker = ""): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // Dieselbe Datei nimmt Belegt nur einmal auf: Die Kennung macht jedes PDF zu einem eigenen
  doc.setSubject(marker);
  doc.addPage([200, 200]);
  const hex = (character: string) => PDFString.of(character.repeat(32));
  doc.context.trailerInfo.Encrypt = doc.context.register(
    doc.context.obj({ Filter: "Standard", V: 1, R: 2, Length: 40, P: -44, O: hex("o"), U: hex("u") }),
  );
  doc.context.trailerInfo.ID = doc.context.obj([hex("i"), hex("i")]);
  return doc.save({ useObjectStreams: false });
}
