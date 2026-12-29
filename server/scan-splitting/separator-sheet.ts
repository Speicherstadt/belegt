import { PDFDocument, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import { type BarcodeImage, encodeBarcode } from "./barcode.ts";

/** Vorgabe für TRENNBLATT_CODE */
export const DEFAULT_SEPARATOR_CODE = "BELEGT-TRENNER";

/** Zeichnet die schwarzen Module eines Codes als Rechtecke: scharf in jeder Druckauflösung */
function drawBarcode(page: PDFPage, s: BarcodeImage, x: number, y: number, moduleWidth: number, moduleHeight: number) {
  for (let row = 0; row < s.height; row++) {
    for (let column = 0; column < s.width; column++) {
      if (s.data[row * s.width + column] !== 0) continue;
      page.drawRectangle({
        x: x + column * moduleWidth,
        y: y + (s.height - 1 - row) * moduleHeight,
        width: moduleWidth,
        height: moduleHeight,
        color: rgb(0, 0, 0),
      });
    }
  }
}

const cache = new Map<string, Promise<Uint8Array>>();

/**
 * Ein Trennblatt (A4) mit dem Code als QR-Code und als Code 128 und einem Hinweis auf Deutsch und Englisch. Es kommt
 * zwischen die Belege eines Stapels; Belegt teilt den Scan an dieser Seite und archiviert sie nicht.
 */
export function separatorSheetPdf(code: string = DEFAULT_SEPARATOR_CODE): Promise<Uint8Array> {
  let pdf = cache.get(code);
  if (!pdf) {
    pdf = generateSheet(code);
    cache.set(code, pdf);
    pdf.catch(() => cache.delete(code));
  }
  return pdf;
}

async function generateSheet(code: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Belegt – Trennblatt");
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const [width, height] = [595.28, 841.89];
  const page = doc.addPage([width, height]);
  const drawCenteredText = (text: string, y: number, size: number, font = regular) =>
    page.drawText(text, { x: (width - font.widthOfTextAtSize(text, size)) / 2, y, size: size, font });

  drawCenteredText("Trennblatt", height - 110, 40, bold);
  drawCenteredText("Separator sheet", height - 145, 20);

  const qr = await encodeBarcode(code, "QRCode");
  const qrSize = 240;
  drawBarcode(page, qr, (width - qrSize) / 2, height - 430, qrSize / qr.width, qrSize / qr.height);

  const barcode = await encodeBarcode(code, "Code128");
  const barcodeWidth = Math.min(380, barcode.width * 2);
  drawBarcode(page, barcode, (width - barcodeWidth) / 2, 250, barcodeWidth / barcode.width, 70 / barcode.height);
  drawCenteredText(code, 228, 12);

  drawCenteredText(
    "Lege dieses Blatt zwischen die Belege eines Stapels. Belegt teilt den Scan an dieser Seite;",
    160,
    11,
  );
  drawCenteredText("das Trennblatt selbst wird nicht archiviert.", 145, 11);
  drawCenteredText("Put this sheet between the documents of a stack. Belegt splits the scan at this page;", 115, 10);
  drawCenteredText("the separator sheet itself is not archived.", 101, 10);
  return doc.save();
}
