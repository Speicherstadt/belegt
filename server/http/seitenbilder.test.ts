import { type PageImage, PdfError, type PdfReader } from "@speicherstadt/pdf";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ansichtenErzeugen } from "../ansicht/ansicht.ts";
import { imageDimensions } from "../archive-copies/image-dimensions.ts";
import { pdfLeser } from "../pdf/leser.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { bombePdf, passwortPdf, speicherPdf } from "../test-pdf.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";

/** Ein PDF mit einer Zeile Text je Seite; der Titel macht jedes zu einer eigenen Datei */
async function pdf(text: string, seiten = 1) {
  const doc = await PDFDocument.create();
  doc.setTitle(text);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= seiten; i++)
    doc.addPage([600, 800]).drawText(`${text} Seite ${i}`, { x: 50, y: 700, size: 18, font });
  return new Uint8Array(await doc.save());
}

type Zeilen = { lines: { words: { text: string; x: number; y: number; width: number; height: number }[] }[] };
const woerter = (seite: Zeilen) => seite.lines.flatMap((l) => l.words.map((w) => w.text));

describe.skipIf(!testDatenbankUrl)("Seiten eines PDFs für die Vorschau, gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  // Enge Grenzen, damit ein Test der Zeitgrenze Sekunden dauert, nicht Minuten
  const leser = pdfLeser({ timeoutMs: 1500 });
  const als = (pfad: string, init: RequestInit = {}, c = cookie) => t.anfrage(pfad, init, c);
  const hoch = async (bytes: Uint8Array, name: string) => {
    const f = new FormData();
    f.append("datei", new File([new Uint8Array(bytes)], name));
    return (await (await als("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
  };
  const einordnen = (id: string, entstanden: string) =>
    als(`/api/dokumente/${id}/einordnung`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ art: "beleg", entstanden }),
    });
  beforeAll(async () => {
    t = await testApp({ pdfLeser: leser });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(async () => {
    leser.close();
    await t?.aufraeumen();
  });

  it("nennt Zahl und Größe der Seiten und liefert jede als Bild in einer der festen Breiten", async () => {
    const d = await hoch(await pdf("Rechnung", 2), "rechnung.pdf");
    expect(await (await als(`/api/dokumente/${d.id}/seiten`)).json()).toEqual({
      anzahl: 2,
      groessen: [
        { breite: 600, hoehe: 800 },
        { breite: 600, hoehe: 800 },
      ],
    });
    const bild = await als(`/api/dokumente/${d.id}/seiten/2?breite=900`);
    expect(bild.status).toBe(200);
    // Eine Seite mit wenig Text ist ein PNG; der Kopf nennt den Typ des Bildes, nie den eines PDFs
    expect(bild.headers.get("content-type")).toBe("image/png");
    expect(bild.headers.get("x-content-type-options")).toBe("nosniff");
    expect(bild.headers.get("cache-control")).toBe("private, no-store");
    expect(imageDimensions(new Uint8Array(await bild.arrayBuffer()))).toEqual({ width: 900, height: 1200 });
    // Ohne Angabe die kleine Breite für die Miniaturen
    const klein = await als(`/api/dokumente/${d.id}/seiten/1`);
    expect(imageDimensions(new Uint8Array(await klein.arrayBuffer()))?.width).toBe(200);

    expect((await als(`/api/dokumente/${d.id}/seiten/3`)).status).toBe(404);
    expect((await als(`/api/dokumente/${d.id}/seiten/abc`)).status).toBe(400);
    // Die Breite ist keine freie Zahl: Jede andere wäre ein neues Bild, das der Server rechnen müsste
    for (const width of ["901", "100000", "-1", "abc"])
      expect((await als(`/api/dokumente/${d.id}/seiten/1?breite=${width}`)).status, width).toBe(400);
    expect((await als(`/api/dokumente/${d.id}/seiten?fassung=geheim`)).status).toBe(400);
  });

  it("liefert den Text einer Seite mit der Lage jedes Worts, für die Textebene über dem Bild", async () => {
    const d = await hoch(await pdf("Stromrechnung Oktober"), "strom.pdf");
    const res = await als(`/api/dokumente/${d.id}/seiten/1/text`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    // Der Text ist der Inhalt des Dokuments wie das Bild: Der Browser behält ihn nicht
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const seite = (await res.json()) as Zeilen & { width: number; height: number; truncated: boolean };
    expect([seite.width, seite.height, seite.truncated]).toEqual([600, 800, false]);
    expect(woerter(seite)).toEqual(["Stromrechnung", "Oktober", "Seite", "1"]);
    // drawText bei x 50, Grundlinie 700 pt von unten: Das Wort beginnt 50 pt von links, etwa 100 pt von oben
    const [erstes] = seite.lines[0]!.words;
    expect(erstes!.x).toBeCloseTo(50, 0);
    expect(erstes!.y).toBeGreaterThan(75);
    expect(erstes!.y + erstes!.height).toBeLessThan(110);
    expect((await als(`/api/dokumente/${d.id}/seiten/2/text`)).status).toBe(404);
  });

  it("findet einen Text im Dokument mit Seite und Kasten je Treffer, ohne ihn im Browser zu lassen", async () => {
    const d = await hoch(await pdf("Wasserrechnung Juni", 3), "wasser.pdf");
    const res = await als(`/api/dokumente/${d.id}/suche?q=${encodeURIComponent("SEITE")}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const gefunden = (await res.json()) as {
      hits: { page: number; boxes: { x: number; y: number }[] }[];
      truncated: boolean;
    };
    // Ohne Rücksicht auf Groß- und Kleinschreibung, auf jeder der drei Seiten einmal
    expect(gefunden.hits.map((h) => h.page)).toEqual([1, 2, 3]);
    expect(gefunden.truncated).toBe(false);
    // „Seite“ steht hinter „Wasserrechnung Juni“ in der Zeile bei 50 pt
    expect(gefunden.hits[0]!.boxes[0]!.x).toBeGreaterThan(50);
    expect(await (await als(`/api/dokumente/${d.id}/suche?q=Gas`)).json()).toEqual({ hits: [], truncated: false });
  });

  it("Angriff: Ein Suchtext über 256 Zeichen oder ohne Inhalt erreicht den Leser nicht", async () => {
    const d = await hoch(await pdf("Grenze"), "grenze.pdf");
    for (const q of ["", "x".repeat(257)])
      expect((await als(`/api/dokumente/${d.id}/suche?q=${q}`)).status, `${q.length} Zeichen`).toBe(400);
    expect((await als(`/api/dokumente/${d.id}/suche`)).status).toBe(400);
    expect((await als(`/api/dokumente/${d.id}/suche?q=${"x".repeat(256)}`)).status).toBe(200);
  });

  it("sagt bei einem PDF mit Passwort und bei einem beschädigten, warum es keine Vorschau gibt", async () => {
    const gesperrt = await hoch(await passwortPdf(), "gesperrt.pdf");
    for (const pfad of ["seiten", "seiten/1", "seiten/1/text", "suche?q=Rechnung"]) {
      const res = await als(`/api/dokumente/${gesperrt.id}/${pfad}`);
      expect(res.status, pfad).toBe(422);
      expect(await res.json()).toEqual({ fehler: "Das PDF ist mit einem Passwort geschützt", code: "password" });
    }
    const kaputt = await hoch(new TextEncoder().encode("%PDF-1.7\nkein echtes PDF"), "kaputt.pdf");
    const res = await als(`/api/dokumente/${kaputt.id}/seiten`);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ fehler: "Das PDF lässt sich nicht lesen", code: "unreadable" });
    // Kein PDF: Eine HTML-Seite, die sich als PDF ausgibt, öffnet der Leser nicht
    const text = await hoch(new TextEncoder().encode("nur Text"), "notiz.txt");
    expect((await als(`/api/dokumente/${text.id}/seiten`)).status).toBe(404);
  });

  it("Angriff: Ein PDF, das ewig rechnet, endet an der Zeitgrenze, ohne Server und andere Dokumente aufzuhalten", async () => {
    const bombe = await hoch(await bombePdf(), "bombe.pdf");
    const gut = await hoch(await pdf("Unbeteiligt"), "gut.pdf");
    const start = Date.now();
    const haengt = als(`/api/dokumente/${bombe.id}/seiten/1?breite=900`);
    // Während der Arbeitsprozess rechnet, antwortet der Server weiter
    await new Promise((r) => setTimeout(r, 300));
    const nebenbei = Date.now();
    expect((await als("/api/dokumente")).status).toBe(200);
    expect((await t.anfrage("/healthz")).status).toBe(200);
    expect(Date.now() - nebenbei).toBeLessThan(1000);

    const res = await haengt;
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ fehler: "Das Lesen des PDFs hat zu lange gedauert", code: "timeout" });
    expect(Date.now() - start).toBeLessThan(5000);

    // Der Arbeitsprozess wurde beendet; das nächste Dokument bekommt einen neuen
    const danach = await als(`/api/dokumente/${gut.id}/seiten/1?breite=600`);
    expect(danach.status).toBe(200);
    expect((await danach.arrayBuffer()).byteLength).toBeGreaterThan(100);

    // Dieselbe Seite noch einmal kostet nicht wieder die volle Zeit: Der Server merkt sich, woran sie scheiterte
    const wieder = Date.now();
    const nochmal = await als(`/api/dokumente/${bombe.id}/seiten/1?breite=900`);
    expect(nochmal.status).toBe(422);
    expect(((await nochmal.json()) as { code: string }).code).toBe("timeout");
    expect(Date.now() - wieder).toBeLessThan(500);
  });

  it("Angriff: Wer viele Seiten auf einmal verlangt, bekommt 503 mit Retry-After statt einer endlosen Schlange", async () => {
    const d = await hoch(await pdf("Viele", 1), "viele.pdf");
    const antworten = await Promise.all(Array.from({ length: 120 }, () => als(`/api/dokumente/${d.id}/seiten/1`)));
    const status = antworten.map((r) => r.status);
    expect(status.filter((s) => s === 200).length).toBeGreaterThan(0);
    const abgelehnt = antworten.filter((r) => r.status === 503);
    expect(abgelehnt.length).toBeGreaterThan(0);
    expect(abgelehnt[0]!.headers.get("retry-after")).toBe("5");
    expect(status.every((s) => s === 200 || s === 503)).toBe(true);
  });

  it("zeigt die Seiten der Ansicht einer Office-Datei; ohne Ansicht 404", async () => {
    const { strToU8, zipSync } = await import("fflate");
    const docx = await hoch(
      zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w:document/>") }),
      "brief.docx",
    );
    expect((await als(`/api/dokumente/${docx.id}/seiten?fassung=ansicht`)).status).toBe(404);
    const ansicht = await pdf("Ansicht des Briefs");
    await ansichtenErzeugen(t, "http://vorschau", { abfragen: async () => new Response(ansicht) });
    expect(await (await als(`/api/dokumente/${docx.id}/seiten?fassung=ansicht`)).json()).toMatchObject({ anzahl: 1 });
    const text = (await (await als(`/api/dokumente/${docx.id}/seiten/1/text?fassung=ansicht`)).json()) as Zeilen;
    expect(woerter(text)).toContain("Briefs");
    expect((await als(`/api/dokumente/${docx.id}/seiten/1?fassung=ansicht&breite=600`)).status).toBe(200);
    // Das Original ist kein PDF, eine Archivfassung hat es nicht
    expect((await als(`/api/dokumente/${docx.id}/seiten`)).status).toBe(404);
    expect((await als(`/api/dokumente/${docx.id}/seiten?fassung=archivfassung`)).status).toBe(404);
  });

  it("Rechte: Prüfer sehen Seiten nur in ihrem Zeitraum, Tokens gar nicht, gelöschte Dokumente niemand", async () => {
    const drin = await hoch(await pdf("Drin"), "drin.pdf");
    const draussen = await hoch(await pdf("Draußen"), "draussen.pdf");
    await einordnen(drin.id, "2024-03-01");
    await einordnen(draussen.id, "2021-03-01");
    const pruefer = await zugangAnlegen(t, cookie, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
    });
    for (const pfad of ["seiten", "seiten/1?breite=600", "seiten/1/text", "suche?q=Drin"]) {
      expect((await als(`/api/dokumente/${drin.id}/${pfad}`, {}, pruefer)).status, pfad).toBe(200);
      expect((await als(`/api/dokumente/${draussen.id}/${pfad}`, {}, pruefer)).status, pfad).toBe(404);
      expect((await t.anfrage(`/api/dokumente/${drin.id}/${pfad}`)).status, pfad).toBe(401);
    }
    const token = await tokenAnlegen(t, cookie, "lesen");
    for (const pfad of ["seiten/1", "suche?q=Drin"]) {
      const mitToken = await t.anfrage(`/api/dokumente/${drin.id}/${pfad}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(mitToken.status, pfad).toBe(403);
    }

    const weg = await hoch(await pdf("Weg"), "weg.pdf");
    await als(`/api/dokumente/${weg.id}/einordnung`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ art: "frei", entstanden: "2026-01-02" }),
    });
    expect((await als(`/api/dokumente/${weg.id}/loeschung`, { method: "POST" })).status).toBe(201);
    for (const pfad of ["seiten", "seiten/1", "seiten/1/text", "suche?q=Weg"])
      expect((await als(`/api/dokumente/${weg.id}/${pfad}`)).status, pfad).toBe(410);
  });
});

// Eine eigene App mit eigener Datenbank: testApp leert die Datenbank dieses Laufs
describe.skipIf(!testDatenbankUrl)("Speichergrenze des Lesers, gegen Postgres", { timeout: 60_000 }, () => {
  it("Angriff: Ein PDF, das die Speichergrenze reißt, ergibt eine Meldung statt eines vollen Servers", async () => {
    // Eine Dekompressionsbombe: 4 MB, deren Seite beim Lesen über 500 MiB braucht. Die Grenze liegt weit über dem, was
    // der Arbeitsprozess für ein gewöhnliches PDF braucht (gut 100 MiB), und der Auftrag dauert länger als die 100 ms
    // zwischen zwei Messungen: Der Test hängt nicht davon ab, wie schnell der Rechner ist
    const knapp = pdfLeser({ maxMemoryBytes: 256 * 1024 * 1024 });
    const t = await testApp({ pdfLeser: knapp });
    try {
      const cookie = (await t.registrieren("anna@example.org")).cookie;
      const f = new FormData();
      f.append("datei", new File([new Uint8Array(await speicherPdf())], "speicher.pdf"));
      const d = (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, cookie)).json()) as {
        id: string;
      };
      const res = await t.anfrage(`/api/dokumente/${d.id}/seiten/1`, {}, cookie);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ fehler: "Das Lesen des PDFs braucht zu viel Speicher", code: "memory" });
      expect((await t.anfrage("/healthz")).status).toBe(200);
    } finally {
      knapp.close();
      await t.aufraeumen();
    }
  });
});

/**
 * Ein Leser ohne Arbeitsprozess, der Bilder erst liefert, wenn frei() aufgerufen ist, und einmal mit fehler scheitern
 * kann: So lässt sich zählen, welche Aufträge ihn erreichen
 */
function steuerbarerLeser() {
  const wartend: (() => void)[] = [];
  const zustand = { auftraege: 0, offen: false, fehler: null as PdfError | null };
  const bild: PageImage = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), type: "image/png", width: 200, height: 1 };
  const leser: PdfReader = {
    pageCount: async () => 1,
    info: async () => ({ pages: 1, sizes: [{ width: 600, height: 800 }] }),
    search: async () => ({ hits: [], truncated: false }),
    pageImage: async () => {
      zustand.auftraege++;
      const fehler = zustand.fehler;
      zustand.fehler = null;
      if (fehler) throw fehler;
      if (!zustand.offen) await new Promise<void>((r) => wartend.push(r));
      return bild;
    },
    pageText: async () => ({ width: 600, height: 800, lines: [], truncated: false }),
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
  "Grenzen der Seitenbilder je Person und Merker, gegen Postgres",
  { timeout: 60_000 },
  () => {
    it("Angriff: Eine Person hat höchstens 60 Aufträge offen; die Aufträge anderer kommen trotzdem an", async () => {
      const { leser, zustand, frei } = steuerbarerLeser();
      const t = await testApp({ pdfLeser: leser });
      try {
        const anna = (await t.registrieren("anna@example.org")).cookie;
        const f = new FormData();
        f.append("datei", new File([new Uint8Array(await pdf("Grenze"))], "grenze.pdf"));
        const d = (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, anna)).json()) as {
          id: string;
        };
        const bert = await zugangAnlegen(t, anna, "bert@example.org", {
          rolle: "mitarbeiter",
          recht: "lesen",
          sichtbereich: {},
        });

        const vonAnna = Array.from({ length: 61 }, () => t.anfrage(`/api/dokumente/${d.id}/seiten/1`, {}, anna));
        // Sechzig sind offen (einer beim Leser, die anderen in Annas Reihe), erst dann wird der nächste abgelehnt
        expect((await Promise.race(vonAnna)).status).toBe(503);
        expect(zustand.auftraege).toBe(1);
        const vonBert = t.anfrage(`/api/dokumente/${d.id}/seiten/1`, {}, bert);
        // Der Auftrag von Bert erreicht den Leser, während die von Anna noch warten
        await bisZu(() => zustand.auftraege >= 2);
        frei();

        const status = (await Promise.all(vonAnna)).map((r) => r.status);
        expect(status.filter((s) => s === 200)).toHaveLength(60);
        const abgelehnt = (await Promise.all(vonAnna)).filter((r) => r.status === 503);
        expect(abgelehnt).toHaveLength(1);
        expect(abgelehnt[0]!.headers.get("retry-after")).toBe("5");
        expect((await vonBert).status).toBe(200);
      } finally {
        await t.aufraeumen();
      }
    });

    it("Angriff: Ein PDF, das der Leser als zu groß ablehnt, lädt er einmal, nicht für jede Seite und Breite neu", async () => {
      const { leser, zustand, frei } = steuerbarerLeser();
      frei();
      const t = await testApp({ pdfLeser: leser });
      try {
        const anna = (await t.registrieren("anna@example.org")).cookie;
        const f = new FormData();
        f.append("datei", new File([new Uint8Array(await pdf("Riesig"))], "riesig.pdf"));
        const d = (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, anna)).json()) as {
          id: string;
        };

        // Der Leser holt das ganze PDF aus dem Speicher (bis 100 MB), bevor er es als zu groß ablehnt
        zustand.fehler = new PdfError("too-large");
        const erst = await t.anfrage(`/api/dokumente/${d.id}/seiten/1?breite=900`, {}, anna);
        expect(erst.status).toBe(422);
        expect(await erst.json()).toEqual({ fehler: "Das PDF ist zu groß", code: "too-large" });

        // Das gilt für das ganze Dokument: Andere Seiten und Breiten erreichen den Leser nicht mehr
        for (const pfad of ["seiten/2?breite=600", "seiten/3?breite=1800", "seiten/1?breite=1200"]) {
          const wieder = await t.anfrage(`/api/dokumente/${d.id}/${pfad}`, {}, anna);
          expect(wieder.status, pfad).toBe(422);
          expect(((await wieder.json()) as { code: string }).code, pfad).toBe("too-large");
        }
        expect(zustand.auftraege).toBe(1);
      } finally {
        await t.aufraeumen();
      }
    });

    it("Was mit 503 und Retry-After abgelehnt ist, geht beim nächsten Versuch wieder an den Leser", async () => {
      const { leser, zustand, frei } = steuerbarerLeser();
      frei();
      const t = await testApp({ pdfLeser: leser });
      try {
        const anna = (await t.registrieren("anna@example.org")).cookie;
        const f = new FormData();
        f.append("datei", new File([new Uint8Array(await pdf("Absturz"))], "absturz.pdf"));
        const d = (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, anna)).json()) as {
          id: string;
        };

        // Der Arbeitsprozess endet einmal unerwartet (etwa vom System beendet); der Server sagt: gleich noch einmal
        zustand.fehler = new PdfError("crashed");
        const erst = await t.anfrage(`/api/dokumente/${d.id}/seiten/1`, {}, anna);
        expect(erst.status).toBe(503);
        expect(erst.headers.get("retry-after")).toBe("5");

        const dann = await t.anfrage(`/api/dokumente/${d.id}/seiten/1`, {}, anna);
        expect(dann.status).toBe(200);
        expect(zustand.auftraege).toBe(2);
      } finally {
        await t.aufraeumen();
      }
    });
  },
);
