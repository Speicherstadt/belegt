import { type PageImage, PdfError, type PdfReader, type PdfSource } from "@speicherstadt/pdf";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

/*
 * Der Leser für die Vorschau arbeitet einen Auftrag nach dem anderen ab, für alle Personen zusammen. Ein Auftrag, der
 * an die Zeitgrenze stößt, hält ihn 20 Sekunden lang auf. Diese Tests prüfen, dass ein einzelnes PDF und eine einzelne
 * Person damit die Vorschau der anderen nicht minutenlang aufhalten (Sicherheitsprüfung zu #100).
 */

/** Ein PDF mit leeren Seiten; der Titel macht jedes zu einer eigenen Datei */
async function pdf(titel: string, seiten = 1) {
  const doc = await PDFDocument.create();
  doc.setTitle(titel);
  for (let i = 0; i < seiten; i++) doc.addPage([600, 800]);
  return new Uint8Array(await doc.save());
}

const BILD: PageImage = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), type: "image/png", width: 200, height: 1 };

/**
 * Ein Leser ohne Arbeitsprozess, der festhält, in welcher Reihenfolge die Aufträge bei ihm ankommen. Bilder liefert er
 * erst nach frei(); ein Dokument, dessen Schlüssel in zeitgrenze steht, scheitert immer an der Zeitgrenze.
 */
function zaehlenderLeser() {
  const wartend: (() => void)[] = [];
  const zustand = { angekommen: [] as string[], offen: false, zeitgrenze: new Set<string>() };
  const auftrag = async (quelle: PdfSource) => {
    zustand.angekommen.push(quelle.key);
    if (zustand.zeitgrenze.has(quelle.key)) throw new PdfError("timeout");
    if (!zustand.offen) await new Promise<void>((r) => wartend.push(r));
  };
  const leser: PdfReader = {
    pageCount: async () => 40,
    info: async () => ({ pages: 40, sizes: [{ width: 600, height: 800 }] }),
    search: async () => ({ hits: [], truncated: false }),
    pageImage: async (quelle) => {
      await auftrag(quelle);
      return BILD;
    },
    pageText: async (quelle) => {
      await auftrag(quelle);
      return { width: 600, height: 800, lines: [], truncated: false };
    },
    close: () => {},
  };
  const frei = () => {
    zustand.offen = true;
    for (const r of wartend.splice(0)) r();
  };
  return { leser, zustand, frei };
}

const bisZu = async (bedingung: () => boolean) => {
  for (let i = 0; i < 500 && !bedingung(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(bedingung()).toBe(true);
};

describe.skipIf(!testDatenbankUrl)(
  "Vorschau: Ein PDF und eine Person halten die anderen nicht auf, gegen Postgres",
  {
    timeout: 60_000,
  },
  () => {
    async function aufbau() {
      const { leser, zustand, frei } = zaehlenderLeser();
      const t = await testApp({ pdfReader: leser });
      const anna = (await t.registrieren("anna@example.org")).cookie;
      const hoch = async (titel: string) => {
        const f = new FormData();
        f.append("datei", new File([new Uint8Array(await pdf(titel, 2))], `${titel}.pdf`));
        const r = await t.anfrage("/api/dokumente", { method: "POST", body: f }, anna);
        return (await r.json()) as { id: string; sha256: string };
      };
      return { t, zustand, frei, anna, hoch };
    }

    it("Angriff: Ein PDF, dessen Seiten alle an die Zeitgrenze stoßen, kostet den Leser nur wenige Aufträge", async () => {
      const { t, zustand, frei, anna, hoch } = await aufbau();
      try {
        frei();
        const bombe = await hoch("bombe");
        const harmlos = await hoch("harmlos");
        zustand.zeitgrenze.add(bombe.sha256);

        // Wer das Dokument öffnet und blättert, verlangt Bild und Text jeder Seite: 40 Aufträge, jeder ein anderer
        const antworten = await Promise.all(
          Array.from({ length: 20 }, (_, i) => i + 1).flatMap((nr) => [
            t.anfrage(`/api/dokumente/${bombe.id}/seiten/${nr}?breite=900`, {}, anna),
            t.anfrage(`/api/dokumente/${bombe.id}/seiten/${nr}/text`, {}, anna),
          ]),
        );
        expect(antworten.map((r) => r.status)).toEqual(Array.from({ length: 40 }, () => 422));
        expect(await antworten.at(-1)!.json()).toMatchObject({ code: "timeout" });
        // Jeder dieser Aufträge hält den Leser bis zur Zeitgrenze auf (20 s): höchstens drei, nicht vierzig
        expect(zustand.angekommen.filter((k) => k === bombe.sha256).length).toBeLessThanOrEqual(3);

        // Auch die Seiten, nach denen noch niemand gefragt hat, kosten danach nichts mehr; andere Dokumente gehen weiter
        const spaeter = await t.anfrage(`/api/dokumente/${bombe.id}/seiten/33?breite=1200`, {}, anna);
        expect(spaeter.status).toBe(422);
        expect(zustand.angekommen.filter((k) => k === bombe.sha256).length).toBeLessThanOrEqual(3);
        expect((await t.anfrage(`/api/dokumente/${harmlos.id}/seiten/1`, {}, anna)).status).toBe(200);
      } finally {
        await t.aufraeumen();
      }
    });

    it("Angriff: Wer viele Aufträge offen hat, hält den Auftrag einer anderen Person höchstens einen lang auf", async () => {
      const { t, zustand, frei, anna, hoch } = await aufbau();
      try {
        const vonAnna = await hoch("anna");
        const fuerBert = await hoch("bert");
        const bert = await zugangAnlegen(t, anna, "bert@example.org", {
          rolle: "mitarbeiter",
          recht: "lesen",
          sichtbereich: {},
        });

        // Anna verlangt 30 Seitenbilder auf einmal; der Leser hält jedes fest, bis frei() kommt
        const annas = Array.from({ length: 30 }, (_, i) =>
          t.anfrage(`/api/dokumente/${vonAnna.id}/seiten/${i + 1}?breite=900`, {}, anna),
        );
        await bisZu(() => zustand.angekommen.length >= 1);
        await new Promise((r) => setTimeout(r, 300));
        const berts = t.anfrage(`/api/dokumente/${fuerBert.id}/seiten/1`, {}, bert);
        await bisZu(() => zustand.angekommen.includes(fuerBert.sha256));

        // Vor dem Auftrag von Bert steht beim Leser höchstens der eine von Anna, der gerade läuft, nicht alle dreißig
        expect(zustand.angekommen.indexOf(fuerBert.sha256)).toBeLessThanOrEqual(1);

        frei();
        expect((await berts).status).toBe(200);
        expect((await Promise.all(annas)).map((r) => r.status)).toEqual(Array.from({ length: 30 }, () => 200));
      } finally {
        await t.aufraeumen();
      }
    });
  },
);
