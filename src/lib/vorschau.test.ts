import { describe, expect, it } from "vitest";
import { vorschauVon } from "./vorschau.ts";

const dokument = (mimeType: string, rest: { archivfassung?: boolean; ansicht?: boolean } = {}) => ({
  mimeType,
  archivfassung: false,
  ansicht: false,
  ...rest,
});

describe("Vorschau eines Dokuments", () => {
  it("zeigt PDFs als Seiten des Originals, Scans als Seiten ihrer durchsuchbaren Fassung", () => {
    expect(vorschauVon(dokument("application/pdf"))).toEqual({ art: "seiten", fassung: "original" });
    expect(vorschauVon(dokument("application/pdf", { archivfassung: true }))).toEqual({
      art: "seiten",
      fassung: "archivfassung",
    });
    expect(vorschauVon(dokument("image/png", { archivfassung: true }))).toEqual({
      art: "seiten",
      fassung: "archivfassung",
    });
  });

  it("zeigt Bilder selbst, Office-Dateien über ihre Ansicht und alles andere nicht", () => {
    expect(vorschauVon(dokument("image/jpeg"))).toEqual({ art: "bild" });
    expect(vorschauVon(dokument("image/heic"))).toBeNull();
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(vorschauVon(dokument(docx))).toBeNull();
    expect(vorschauVon(dokument(docx, { ansicht: true }))).toEqual({ art: "seiten", fassung: "ansicht" });
    expect(vorschauVon(dokument("message/rfc822"))).toBeNull();
  });
});
