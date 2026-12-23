import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  formatImportedNote,
  mapField,
  mapFieldValue,
  matchesChecksum,
  type PaperlessField,
  parsePaperlessCents,
  parsePaperlessDate,
} from "./field-mapping.ts";

const field = (type: string, extra: Partial<PaperlessField> = {}): PaperlessField => ({
  id: 1,
  name: "Feld",
  type,
  options: [],
  currency: null,
  ...extra,
});

describe("Feldtypen", () => {
  it("bildet jeden Typ aus Paperless-ngx ab", () => {
    expect(mapField(field("string")).type).toBe("text");
    expect(mapField(field("longtext")).type).toBe("text");
    expect(mapField(field("integer")).type).toBe("zahl");
    expect(mapField(field("monetary")).type).toBe("betrag");
    expect(mapField(field("date")).type).toBe("datum");
    expect(mapField(field("boolean")).type).toBe("ja_nein");
    expect(mapField(field("url")).type).toBe("link");
    const auswahl = mapField(
      field("select", {
        options: [
          { id: "a1", label: "Offen" },
          { id: "b2", label: "Bezahlt" },
        ],
      }),
    );
    expect(auswahl).toEqual({ type: "auswahl", options: ["Offen", "Bezahlt"], warning: null });
  });

  it("macht unbekannte Typen, Kommazahlen und Verweise zu Text mit Hinweis", () => {
    for (const typ of ["float", "documentlink", "neuer_typ"]) {
      const a = mapField(field(typ));
      expect(a.type).toBe("text");
      expect(a.warning).toContain("Feld „Feld“");
    }
  });

  it("nimmt Text statt Auswahl, wenn die Optionen nicht in Belegt passen", () => {
    const doppelt = mapField(
      field("select", {
        options: [
          { id: "1", label: "A" },
          { id: "2", label: "a" },
        ],
      }),
    );
    expect(doppelt.type).toBe("text");
    const viele = Array.from({ length: 51 }, (_, i) => ({ id: String(i), label: `O${i}` }));
    expect(mapField(field("select", { options: viele })).type).toBe("text");
  });
});

describe("Betrag aus Paperless-ngx", () => {
  it("liest „EUR12.50“ und ältere Zahlen als ganze Cent", () => {
    expect(parsePaperlessCents("EUR12.50", null)).toEqual({ cent: 1250 });
    expect(parsePaperlessCents("EUR-3.1", null)).toEqual({ cent: -310 });
    expect(parsePaperlessCents("12.5", null)).toEqual({ cent: 1250 });
    expect(parsePaperlessCents("1234", null)).toEqual({ cent: 123400 });
    expect(parsePaperlessCents(0.1, null)).toEqual({ cent: 10 });
    expect(parsePaperlessCents("EUR0.07", null)).toEqual({ cent: 7 });
    expect(parsePaperlessCents("EUR-0.00", null)).toEqual({ cent: 0 });
  });

  it("rechnet nicht mit Fließkommazahlen", () => {
    // 1.15 * 100 wäre als Fließkommazahl 114.99999999999999
    expect(parsePaperlessCents("EUR1.15", null)).toEqual({ cent: 115 });
    expect(parsePaperlessCents("EUR9999999999.99", null)).toEqual({ cent: 999999999999 });
  });

  it("nimmt ohne Währungscode die Vorgabe des Feldes und lehnt andere Währungen ab", () => {
    expect(parsePaperlessCents("12.00", "EUR")).toEqual({ cent: 1200 });
    expect(parsePaperlessCents("12.00", "USD")).toHaveProperty("reason");
    expect(parsePaperlessCents("GBP123.45", null)).toEqual({ reason: "andere Währung als Euro: GBP123.45" });
    expect(parsePaperlessCents("12,50", null)).toHaveProperty("reason");
    expect(parsePaperlessCents("EUR12.505", null)).toHaveProperty("reason");
  });
});

describe("Werte", () => {
  it("bildet Werte auf den Typ in Belegt ab", () => {
    expect(mapFieldValue(field("monetary"), "betrag", "EUR12.50")).toEqual({ value: 1250 });
    expect(mapFieldValue(field("integer"), "zahl", 42)).toEqual({ value: 42 });
    expect(mapFieldValue(field("boolean"), "ja_nein", false)).toEqual({ value: false });
    expect(mapFieldValue(field("date"), "datum", "2026-02-28")).toEqual({ value: "2026-02-28" });
    expect(mapFieldValue(field("url"), "link", "https://example.org/a")).toEqual({ value: "https://example.org/a" });
    expect(mapFieldValue(field("float"), "text", 12.5)).toEqual({ value: "12.5" });
    expect(mapFieldValue(field("documentlink"), "text", [3, 7])).toEqual({ value: "Paperless-ngx: 3, 7" });
    expect(mapFieldValue(field("string"), "text", null)).toBeNull();
  });

  it("findet die Option einer Auswahl über ihre ID oder, bei älteren Versionen, ihren Index", () => {
    const neu = field("select", { options: [{ id: "x1", label: "Offen" }] });
    expect(mapFieldValue(neu, "auswahl", "x1")).toEqual({ value: "Offen" });
    const alt = field("select", {
      options: [
        { id: "0", label: "Offen" },
        { id: "1", label: "Bezahlt" },
      ],
    });
    expect(mapFieldValue(alt, "auswahl", 1)).toEqual({ value: "Bezahlt" });
    expect(mapFieldValue(alt, "auswahl", 9)).toEqual({ note: "Feld: 9 (unbekannte Option)" });
  });

  it("legt in die Notiz, was nicht passt", () => {
    expect(mapFieldValue(field("monetary"), "betrag", "USD5.00")).toEqual({
      note: "Feld: USD5.00 (andere Währung als Euro: USD5.00)",
    });
    expect(mapFieldValue(field("longtext"), "text", "x".repeat(1001))).toHaveProperty("note");
  });
});

describe("Hilfen", () => {
  it("liest den Tag der Entstehung aus Datum oder Zeitpunkt", () => {
    expect(parsePaperlessDate("2026-03-01")).toBe("2026-03-01");
    expect(parsePaperlessDate("2026-02-30")).toBeNull();
    // 23:30 UTC ist in Deutschland schon der nächste Tag
    expect(parsePaperlessDate("2026-03-01T23:30:00Z")).toBe("2026-03-02");
    expect(parsePaperlessDate(null)).toBeNull();
  });

  it("prüft MD5 (ältere Versionen) und SHA-256", () => {
    const bytes = new TextEncoder().encode("Original");
    expect(matchesChecksum(bytes, createHash("md5").update(bytes).digest("hex"))).toBe(true);
    expect(matchesChecksum(bytes, createHash("sha256").update(bytes).digest("hex").toUpperCase())).toBe(true);
    expect(matchesChecksum(bytes, createHash("md5").update("anders").digest("hex"))).toBe(false);
    expect(matchesChecksum(bytes, "abc")).toBe(false);
  });

  it("vermerkt Autor und Zeit einer Notiz und kürzt auf 5000 Zeichen", () => {
    expect(formatImportedNote(" Bitte prüfen ", "anna", "2026-01-02T10:00:00Z")).toBe(
      "Bitte prüfen\n\n(Paperless-ngx: anna, 2026-01-02T10:00:00Z)",
    );
    const lang = formatImportedNote("y".repeat(6000), null, null);
    expect(lang.length).toBe(5000);
    expect(lang).toContain("…\n\n(Paperless-ngx: unbekannt)");
  });
});
