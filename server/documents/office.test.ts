import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractPendingContent, readContent } from "../content/content.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { detectMimeType } from "./mime-type.ts";
import { detectOfficeMimeType, OFFICE_MIME_TYPES, officeText } from "./office.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const types = strToU8(
  '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
);

/** Ein Word-Dokument, so knapp wie es Word gerade noch öffnet */
const docx = (...paragraphs: string[]) =>
  zipSync({
    "[Content_Types].xml": types,
    "word/document.xml": strToU8(
      `<?xml version="1.0"?><w:document ${W}><w:body>${paragraphs.map((a) => `<w:p><w:r><w:t>${a}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`,
    ),
    "word/footer1.xml": strToU8(`<w:ftr ${W}><w:p><w:r><w:t>Fußzeile Muster GmbH</w:t></w:r></w:p></w:ftr>`),
  });

const xlsx = () =>
  zipSync({
    "[Content_Types].xml": types,
    "xl/workbook.xml": strToU8("<workbook/>"),
    "xl/sharedStrings.xml": strToU8("<sst><si><t>Kostenstelle</t></si><si><t>Büromiete März</t></si></sst>"),
    "xl/worksheets/sheet1.xml": strToU8(
      '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>1250.5</v></c></row></sheetData></worksheet>',
    ),
  });

const pptx = () =>
  zipSync({
    "[Content_Types].xml": types,
    "ppt/presentation.xml": strToU8("<p:presentation/>"),
    "ppt/slides/slide2.xml": strToU8("<p:sld><a:p><a:r><a:t>Zweite Folie</a:t></a:r></a:p></p:sld>"),
    "ppt/slides/slide1.xml": strToU8("<p:sld><a:p><a:r><a:t>Jahresplanung 2027</a:t></a:r></a:p></p:sld>"),
  });

/** OpenDocument: mimetype zuerst und unkomprimiert, wie es ODF verlangt */
const odt = () =>
  zipSync(
    {
      mimetype: [strToU8(OFFICE_MIME_TYPES.odt), { level: 0 }],
      "content.xml": strToU8(
        "<office:document-content><office:body><office:text><text:h>Protokoll</text:h><text:p>Beschluss &amp; Vertrag über 3&#160;Jahre</text:p></office:text></office:body></office:document-content>",
      ),
    },
    {},
  );

describe("Text aus Office-Dateien", () => {
  it("erkennt den Typ am Inhalt, nicht an der Endung", () => {
    expect(detectOfficeMimeType(docx("x"))).toBe(OFFICE_MIME_TYPES.docx);
    expect(detectOfficeMimeType(xlsx())).toBe(OFFICE_MIME_TYPES.xlsx);
    expect(detectOfficeMimeType(pptx())).toBe(OFFICE_MIME_TYPES.pptx);
    expect(detectOfficeMimeType(odt())).toBe(OFFICE_MIME_TYPES.odt);
    expect(detectOfficeMimeType(zipSync({ "bild.png": new Uint8Array([1, 2, 3]) }))).toBeNull();
    expect(detectOfficeMimeType(strToU8("kein zip"))).toBeNull();
  });

  it("liest Absätze, Kopf- und Fußzeilen, Zellen und Folien in Reihenfolge, mit Umlauten und Entitäten", () => {
    expect(officeText(docx("Rechnung Nr. 42", "Betrag &amp; Steuer"), OFFICE_MIME_TYPES.docx)).toBe(
      "Rechnung Nr. 42\nBetrag & Steuer\n\nFußzeile Muster GmbH",
    );
    const table = officeText(xlsx(), OFFICE_MIME_TYPES.xlsx);
    expect(table).toContain("Büromiete März");
    expect(table).toContain("1250.5");
    expect(officeText(pptx(), OFFICE_MIME_TYPES.pptx)).toBe("Jahresplanung 2027\n\nZweite Folie");
    expect(officeText(odt(), OFFICE_MIME_TYPES.odt)).toBe("Protokoll\nBeschluss & Vertrag über 3 Jahre");
  });

  it("entpackt keine ZIP-Bombe", () => {
    const bomb = zipSync({
      "[Content_Types].xml": types,
      "word/document.xml": [new Uint8Array(60 * 1024 * 1024), { level: 9 }],
    });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => officeText(bomb, OFFICE_MIME_TYPES.docx)).toThrow("entpackt zu groß");
  });

  it("hängt nicht an einem ZIP, das Milliarden Einträge behauptet", () => {
    // 102 Bytes: ZIP64-Verzeichnisende (APPNOTE 4.3.14) mit 2^32 - 1 Einträgen, aber keinem einzigen
    const b = new Uint8Array(4 + 56 + 20 + 22);
    const v = new DataView(b.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint32(4, 0x06064b50, true);
    v.setUint32(4 + 32, 0xffffffff, true);
    v.setUint32(60, 0x07064b50, true);
    v.setUint32(60 + 8, 4, true);
    v.setUint32(80, 0x06054b50, true);
    v.setUint16(80 + 8, 0xffff, true);
    const start = performance.now();
    expect(detectOfficeMimeType(b)).toBeNull();
    expect(() => officeText(b, OFFICE_MIME_TYPES.docx)).toThrow("invalid zip data");
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("bricht ab, wenn ein ZIP wirklich mehr Einträge hat, als ein Office-Dokument braucht", () => {
    const leer = new Uint8Array(0);
    const teile = Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`word/${i}.xml`, leer]));
    const b = zipSync({ "[Content_Types].xml": leer, "word/document.xml": leer, ...teile }, { level: 0 });
    expect(detectOfficeMimeType(b)).toBeNull();
    expect(() => officeText(b, OFFICE_MIME_TYPES.docx)).toThrow("zu viele Einträge");
  });

  it("erkennt Text und liest auch ältere Dokumente, die als unbekannte Datei gespeichert sind", async () => {
    expect(detectMimeType(strToU8("Name;Betrag\nMiete;1250,50\n"))).toBe("text/plain");
    expect(detectMimeType(new Uint8Array([0x00, 0x01, 0xff, 0xfe]))).toBe("application/octet-stream");
    expect(detectMimeType(docx("x"))).toBe(OFFICE_MIME_TYPES.docx);
    expect((await readContent(docx("Altbestand"), "application/octet-stream")).text).toContain("Altbestand");
  });
});

describe.skipIf(!testDatenbankUrl)("Office-Dateien im Archiv gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("speichert den richtigen Typ und findet Wörter aus dem Inhalt", async () => {
    const upload = async (bytes: Uint8Array, name: string) => {
      const f = new FormData();
      f.append("datei", new File([new Uint8Array(bytes)], name));
      return (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, cookie)).json()) as {
        id: string;
        mimeType: string;
      };
    };
    // Endung absichtlich falsch: der Typ kommt aus dem Inhalt
    const word = await upload(docx("Kündigung Wartungsvertrag Heizung"), "brief.bin");
    expect(word.mimeType).toBe(OFFICE_MIME_TYPES.docx);
    const csv = await upload(strToU8("Lieferant;Betrag\nHolzhandel Beispiel;480,00\n"), "liste.csv");
    expect(csv.mimeType).toBe("text/plain");

    const shortText = await upload(strToU8("ok"), "kurz.txt");
    expect(shortText.mimeType).toBe("text/plain");
    expect(await extractPendingContent(t, { ocr: false })).toEqual({ processed: 3, failed: 0 });
    // Wenig Text ist bei Textdateien kein Scan: auch mit OCR nicht in jedem Lauf neu lesen
    expect(await extractPendingContent(t, { ocr: true })).toEqual({ processed: 0, failed: 0 });
    const search = async (q: string) =>
      (await (await t.anfrage(`/api/dokumente?suche=${encodeURIComponent(q)}`, {}, cookie)).json()).map(
        (d: { id: string }) => d.id,
      );
    expect(await search("Wartungsvertrag")).toEqual([word.id]);
    expect(await search("Holzhandel")).toEqual([csv.id]);
  });
});
