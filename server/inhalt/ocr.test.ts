import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { seitenPng } from "../test-seitenbild.ts";
import { inhalteErzeugen, lesen } from "./inhalt.ts";
import { bildText, ocrVerfuegbar, pdfScanText } from "./ocr.ts";

const TEXT = "Stromrechnung Oktober Müller";

/** Ein „Scan“: PDF mit Text, als PNG gerastert wie aus einem Scanner */
async function scanPng(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([600, 300]).drawText(TEXT, { x: 40, y: 150, font, size: 32 });
  // 600 pt mit 200 dpi
  return seitenPng(await doc.save(), 1667);
}

/**
 * Ein gescanntes PDF: nur ein Bild, keine Textebene. Die Seite hat die Größe des Blatts (600 × 300 pt), das Bild darin
 * 200 dpi, wie ein Scanner es schreibt
 */
async function scanPdf(png: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bild = await doc.embedPng(png);
  const masse = { width: (bild.width * 72) / 200, height: (bild.height * 72) / 200 };
  doc.addPage([masse.width, masse.height]).drawImage(bild, { x: 0, y: 0, ...masse });
  return doc.save();
}

// Tesseract braucht je Seite einige Sekunden, neben den anderen Tests auch mehr
describe.skipIf(!ocrVerfuegbar())("Texterkennung (Tesseract)", { timeout: 60_000 }, () => {
  let png: Uint8Array;
  beforeAll(async () => {
    png = await scanPng();
  });

  it("liest Text aus einem Bild, mit Umlauten", async () => {
    expect(await bildText(png)).toContain(TEXT);
  });

  it("liest ein PDF ohne Textebene über die Texterkennung, aber nur mit ocr", async () => {
    const pdf = await scanPdf(png);
    expect(await lesen(pdf, "application/pdf")).toMatchObject({ text: expect.not.stringContaining("Strom") });
    const g = await lesen(pdf, "application/pdf", { ocr: true });
    expect(g.ocr).toBe(true);
    expect(g.text).toContain(TEXT);
  });

  it("lehnt eine riesige Seite ab, bevor sie gerastert wird", async () => {
    // 1800 × 1800 pt sind mit 300 dpi 56 Millionen Bildpunkte, über MAX_BILDPUNKTE; 14400 pt wären 3,6 Milliarden
    const doc = await PDFDocument.create();
    doc.addPage([1800, 1800]);
    const start = Date.now();
    await expect(pdfScanText(new Uint8Array(await doc.save()))).rejects.toThrow("Seite 1 zu groß");
    expect(Date.now() - start).toBeLessThan(5000);
  });

  describe.skipIf(!testDatenbankUrl)("im Archiv", () => {
    let t: Awaited<ReturnType<typeof testApp>>;
    let inhaber: string;
    beforeAll(async () => {
      t = await testApp();
      inhaber = (await t.registrieren("anna@example.org")).cookie;
    });
    afterAll(() => t?.aufraeumen());

    async function hochladen(bytes: Uint8Array, name: string) {
      const form = new FormData();
      form.append("datei", new File([new Uint8Array(bytes)], name));
      return (await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, inhaber)).json()) as {
        id: string;
      };
    }
    const suche = async (q: string) =>
      (await (await t.anfrage(`/api/dokumente?suche=${encodeURIComponent(q)}`, {}, inhaber)).json()).map(
        (d: { id: string }) => d.id,
      );

    it("liest Scans nach, sobald die Texterkennung da ist, und macht sie durchsuchbar", async () => {
      const bild = await hochladen(png, "scan.png");
      const pdf = await hochladen(await scanPdf(png), "scan.pdf");

      // Ohne Texterkennung: das PDF ohne Text, das Bild gar nicht
      expect(await inhalteErzeugen(t, { ocr: false })).toEqual({ gelesen: 1, fehler: 0 });
      expect(await suche("Stromrechnung")).toEqual([]);

      expect(await inhalteErzeugen(t, { ocr: true })).toEqual({ gelesen: 2, fehler: 0 });
      expect((await suche("Stromrechnung")).sort()).toEqual([bild.id, pdf.id].sort());
      expect(await (await t.anfrage(`/api/dokumente/${bild.id}/inhalt`, {}, inhaber)).json()).toMatchObject({
        ocr: true,
      });

      // Einmal gelesen, nicht noch einmal
      expect(await inhalteErzeugen(t, { ocr: true })).toEqual({ gelesen: 0, fehler: 0 });

      // Noch einmal nur mit weniger als 20 Zeichen; Leerraum zählt nicht
      const again = async (text: string) => {
        await t.sql`update inhalte set ocr = false, text = ${text} where dokument_id = ${pdf.id}`;
        return (await inhalteErzeugen(t, { ocr: true })).gelesen;
      };
      expect(await again("a b\n\t".repeat(10))).toBe(0);
      expect(await again(`  ${"a b\n\t".repeat(9)}a${" ".repeat(50)}`)).toBe(1);
    });
  });
});
