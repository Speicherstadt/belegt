import { describe, expect, it } from "vitest";
import { type CfbEintrag, cfbDatei } from "../test-cfb.ts";
import { detectMimeType, LEGACY_OFFICE_MIME_TYPES } from "./mime-type.ts";

const stream = (name: string, data?: Uint8Array): CfbEintrag => ({ name, typ: 2, daten: data });
const directory = (name: string, children: CfbEintrag[]): CfbEintrag => ({ name, typ: 1, kinder: children });

/** Ein eingebettetes Word-Dokument (OLE-Objekt) als Storage mit seinen Streams */
const embeddedWord = (name: string) =>
  directory(name, [stream("\u0001CompObj"), stream("WordDocument"), stream("1Table")]);

describe("Typ alter Office-Dateien", () => {
  it("erkennt Word, Excel und PowerPoint am Hauptstream unter der Wurzel", () => {
    expect(detectMimeType(cfbDatei([stream("1Table"), stream("WordDocument")]))).toBe(LEGACY_OFFICE_MIME_TYPES.doc);
    expect(detectMimeType(cfbDatei([stream("Workbook")]))).toBe(LEGACY_OFFICE_MIME_TYPES.xls);
    expect(detectMimeType(cfbDatei([stream("Book")]))).toBe(LEGACY_OFFICE_MIME_TYPES.xls);
    expect(detectMimeType(cfbDatei([stream("Current User"), stream("PowerPoint Document")]))).toBe(
      LEGACY_OFFICE_MIME_TYPES.ppt,
    );
    expect(detectMimeType(cfbDatei([stream("EncryptedPackage")]))).toBe("application/octet-stream");
  });

  it("hält eine Excel-Datei mit eingebettetem Word-Dokument für Excel", () => {
    // [MS-XLS] 2.1.7.10: eingebettete Objekte liegen in Storages namens MBD…
    const xls = cfbDatei([stream("Workbook"), embeddedWord("MBD0012AB34")]);
    expect(detectMimeType(xls)).toBe(LEGACY_OFFICE_MIME_TYPES.xls);
  });

  it("hält eine Outlook-Mail (.msg) nicht für Word oder Excel, auch mit Word-Anhang oder dem Wort im Text", () => {
    // [MS-OXMSG] 2.2.2: ein angehängtes Dokument liegt als Storage im Storage des Anhangs
    const withAttachment = cfbDatei([
      stream("__substg1.0_0037001F", Buffer.from("Vertrag", "utf16le")),
      directory("__attach_version1.0_#00000000", [embeddedWord("__substg1.0_3701000D")]),
    ]);
    expect(detectMimeType(withAttachment)).toBe("application/octet-stream");
    const text = cfbDatei([stream("__substg1.0_1000001F", Buffer.from("Anbei das Workbook für März", "utf16le"))]);
    expect(detectMimeType(text)).toBe("application/octet-stream");
  });
});
