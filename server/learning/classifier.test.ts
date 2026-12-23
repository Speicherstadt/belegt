import { describe, expect, it } from "vitest";
import {
  CONFIDENCE_THRESHOLD,
  MIN_TRAINING_EXAMPLES,
  predict,
  type TrainingExample,
  tokenize,
  train,
} from "./classifier.ts";

const FILLER =
  "Sehr geehrte Damen und Herren, anbei erhalten Sie Ihre Unterlagen. Mit freundlichen Grüßen, Kundenservice";
const GROUPS = [
  {
    k: "telekom",
    art: "beleg",
    typ: "rechnung",
    text: "Telekom Deutschland Mobilfunk Rechnung Tarif Magenta Kundennummer",
  },
  {
    k: "stadtwerke",
    art: "beleg",
    typ: "rechnung",
    text: "Stadtwerke Musterstadt Abschlag Strom Gas Zählerstand Verbrauch",
  },
  {
    k: "allianz",
    art: "freiwillig",
    typ: null,
    text: "Allianz Versicherung Police Beitrag Haftpflicht Versicherungsschein",
  },
];

/** je Gruppe n Dokumente; jedes lässt ein anderes Viertel seiner Wörter weg */
function examples(n: number): TrainingExample[] {
  return Array.from({ length: n }).flatMap((_, i) =>
    GROUPS.map((g) => ({
      words: tokenize(
        `${g.text
          .split(" ")
          .filter((_, j) => (i + j) % 4 !== 0)
          .join(" ")} ${FILLER} Nr${i}${g.k}`,
      ),
      kind: g.art,
      correspondent: g.k,
      documentType: g.typ,
      tags: g.k === "telekom" ? ["handy"] : [],
    })),
  );
}

describe("Klassifikator", () => {
  it("liest Wörter klein, ohne Füllwörter und reine Zahlen, jedes einmal, mit Umlauten", () => {
    expect(tokenize("Die Rechnung 2026 der MÜLLER GmbH, Rechnung r2 x")).toEqual(["rechnung", "müller", "gmbh", "r2"]);
  });

  it("lernt Korrespondent, Art, Dokumenttyp und Tags aus Beispielen und erklärt den Vorschlag", () => {
    const m = train(examples(6))!;
    const v = predict(m, tokenize(`Ihre Telekom Mobilfunk Rechnung für März. ${FILLER}`));
    expect(v.korrespondent).toMatchObject({ wert: "telekom", anzahl: 6 });
    expect(v.korrespondent!.sicherheit).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
    expect(v.korrespondent!.woerter).toEqual(expect.arrayContaining(["telekom", "mobilfunk"]));
    expect(v.art).toMatchObject({ wert: "beleg", anzahl: 12 });
    expect(v.dokumenttyp).toMatchObject({ wert: "rechnung" });
    expect(v.tags.map((t) => t.wert)).toEqual(["handy"]);

    const a = predict(m, tokenize("Allianz Police, Beitrag für die Haftpflicht"));
    expect(a.korrespondent?.wert).toBe("allianz");
    expect(a.art?.wert).toBe("freiwillig");
    // Allianz-Dokumente haben keinen Dokumenttyp: der Rest gewinnt, also kein Vorschlag
    expect(a.dokumenttyp).toBeNull();
    expect(a.tags).toEqual([]);
  });

  it("schlägt unter der Schwelle nichts vor: nur Füllwörter oder von allem etwas", () => {
    const m = train(examples(6))!;
    expect(predict(m, tokenize(FILLER))).toEqual({ art: null, korrespondent: null, dokumenttyp: null, tags: [] });
    expect(predict(m, tokenize("Telekom Stadtwerke Allianz")).korrespondent).toBeNull();
    expect(predict(m, [])).toEqual({ art: null, korrespondent: null, dokumenttyp: null, tags: [] });
  });

  it("lernt nichts unter der Mindestmenge, und eine Klasse braucht drei Beispiele", () => {
    expect(train(examples(3).slice(0, MIN_TRAINING_EXAMPLES - 1))).toBeNull();
    const m = train([
      ...examples(4),
      ...Array.from({ length: 2 }, () => ({
        words: tokenize("Finanzamt Steuerbescheid Einkommensteuer"),
        kind: "sonstige",
        correspondent: "finanzamt",
        documentType: null,
        tags: [],
      })),
    ])!;
    expect(m.ziele.korrespondent.map((k) => k.wert)).toEqual(["allianz", "stadtwerke", "telekom"]);
    expect(predict(m, tokenize("Finanzamt Steuerbescheid Einkommensteuer")).korrespondent).toBeNull();
  });

  it("Dokumente ohne Korrespondenten zählen als Rest, nicht als eigene Klasse", () => {
    const m = train(examples(4).map((b) => (b.correspondent === "allianz" ? { ...b, correspondent: null } : b)))!;
    expect(m.ziele.korrespondent.map((k) => k.wert)).toEqual(["stadtwerke", "telekom"]);
    expect(predict(m, tokenize("Allianz Police Beitrag Haftpflicht")).korrespondent).toBeNull();
  });

  it("ein Wort aus nur einem Dokument kommt nicht in den Wortschatz", () => {
    const m = train(examples(4))!;
    expect(m.wortschatz).not.toContain("nr1telekom");
    expect(m.wortschatz).toContain("telekom");
  });
});
