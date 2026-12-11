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
 * ein Foto, eines, an dem jeder Leser ewig rechnet, und eines mit Passwort. Nur pdf-lib, kein Leser.
 */

/**
 * Ein PDF mit einer Seite voller Rauschen (breite × hoehe Punkt, ein Bildpunkt je Punkt), wie ein Foto oder ein Scan
 * in Farbe: Der Leser rastert so eine Seite als JPEG. Mit text steht er schwarz auf fast weißem Rauschen, wie auf
 * gescanntem Papier. Das Rauschen ist immer dasselbe.
 */
export async function fotoPdf({ breite = 400, hoehe = 300, text = "", schrift = 32 } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pixel = new Uint8Array(breite * hoehe * 3);
  // Linearer Kongruenzgenerator (Numerical Recipes), damit der Test keinen Zufall braucht
  let zustand = 42;
  for (let i = 0; i < pixel.length; i++) {
    zustand = (Math.imul(zustand, 1664525) + 1013904223) >>> 0;
    pixel[i] = text ? 240 + (zustand >>> 28) : zustand >>> 24;
  }
  const bild = doc.context.register(
    doc.context.stream(pixel, {
      Type: "XObject",
      Subtype: "Image",
      Width: breite,
      Height: hoehe,
      ColorSpace: "DeviceRGB",
      BitsPerComponent: 8,
    }),
  );
  const seite = doc.addPage([breite, hoehe]);
  const name = seite.node.newXObject("Foto", bild);
  seite.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(breite, 0, 0, hoehe, 0, 0),
    drawObject(name),
    popGraphicsState(),
  );
  if (text)
    seite.drawText(text, { x: 40, y: hoehe / 2, size: schrift, font: await doc.embedFont(StandardFonts.Helvetica) });
  return doc.save();
}

/**
 * Ein PDF von wenigen hundert Bytes, an dem jeder Leser ewig rechnet: zehn Formulare, von denen jedes das nächste
 * zehnmal zeichnet, zusammen zehn Milliarden Rechtecke. Für Tests der Zeitgrenze.
 */
export async function bombePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const form = (inhalt: string, naechstes?: PDFRef) =>
    doc.context.register(
      doc.context.stream(inhalt, {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 600, 800],
        Resources: { XObject: naechstes ? { F: naechstes } : {} },
      }),
    );
  const aussen = Array.from({ length: 9 }).reduce<PDFRef>(
    (naechstes) => form("/F Do ".repeat(10), naechstes),
    form("0 0 600 800 re f"),
  );
  const seite = doc.addPage([600, 800]);
  seite.pushOperators(drawObject(seite.node.newXObject("F", aussen)));
  return doc.save();
}

/**
 * Ein PDF, das ein Passwort verlangt: Standardverschlüsselung (PDF 1.7, 7.6.3) mit Einträgen O und U, zu denen das
 * leere Passwort nicht passt. Ein Leser fragt dann nach dem Passwort, statt den Inhalt zu zeigen.
 */
export async function passwortPdf(kennung = ""): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // Dieselbe Datei nimmt Belegt nur einmal auf: Die Kennung macht jedes PDF zu einem eigenen
  doc.setSubject(kennung);
  doc.addPage([200, 200]);
  const hex = (zeichen: string) => PDFString.of(zeichen.repeat(32));
  doc.context.trailerInfo.Encrypt = doc.context.register(
    doc.context.obj({ Filter: "Standard", V: 1, R: 2, Length: 40, P: -44, O: hex("o"), U: hex("u") }),
  );
  doc.context.trailerInfo.ID = doc.context.obj([hex("i"), hex("i")]);
  return doc.save({ useObjectStreams: false });
}
