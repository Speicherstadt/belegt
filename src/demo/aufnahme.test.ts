import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STANDARD_BREITE, vorschauVon } from "../lib/vorschau.ts";
import { type Aufnahme, DEMO_SEITEN, schluessel } from "./aufnahme.ts";

/*
 * Die eingecheckte Aufnahme (demo/) passt zur App: Ändert sich, was die Vorschau abfragt, und niemand nimmt die Demo neu
 * auf (docs/entwicklung.md), zeigte sie zu jedem PDF nur einen Fehler.
 */
const ordner = new URL("../../demo/", import.meta.url);
const aufnahme = JSON.parse(readFileSync(new URL("aufnahme.json", ordner), "utf8")) as Aufnahme;
type Details = Parameters<typeof vorschauVon>[0];

describe("Aufnahme der Demo", () => {
  const seiten = () =>
    (aufnahme.listen.alle ?? []).flatMap(({ id }) => {
      const details = aufnahme.antworten[`/api/dokumente/${id}`];
      const vorschau = details && "json" in details ? vorschauVon(details.json as Details) : null;
      if (vorschau?.art !== "seiten") return [];
      const fassung = vorschau.fassung === "original" ? "" : `fassung=${vorschau.fassung}`;
      const info = aufnahme.antworten[schluessel(`/api/dokumente/${id}/seiten`, fassung)] as {
        json: { anzahl: number; groessen: unknown[] };
      };
      expect(info.json.groessen, id).toHaveLength(info.json.anzahl);
      return Array.from({ length: Math.min(info.json.anzahl, DEMO_SEITEN) }, (_, i) => ({
        pfad: `/api/dokumente/${id}/seiten/${i + 1}`,
        fassung,
      }));
    });

  it("hat zu jeder Seite eines PDFs das Bild in der Breite der Vorschau und den Text", () => {
    const alle = seiten();
    expect(alle.length).toBeGreaterThan(5);
    for (const { pfad, fassung } of alle) {
      const bild = aufnahme.antworten[schluessel(pfad, `breite=${STANDARD_BREITE}&${fassung}`)];
      expect(bild, pfad).toMatchObject({ status: 200, typ: expect.stringMatching(/^image\//) });
      const text = aufnahme.antworten[schluessel(`${pfad}/text`, fassung)];
      expect(text, pfad).toMatchObject({ status: 200, json: { lines: expect.any(Array) } });
    }
  });

  it("jede genannte Datei liegt in demo/dateien", () => {
    for (const a of Object.values(aufnahme.antworten))
      if ("datei" in a) expect(existsSync(new URL(`dateien/${a.datei}`, ordner)), a.datei).toBe(true);
  });
});
