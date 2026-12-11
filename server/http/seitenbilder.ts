import type { PdfErrorCode, PdfReader, PdfSource } from "@speicherstadt/pdf";
import type { Context } from "hono";
import { z } from "zod";
import { ansichtZu, hatAnsicht } from "../ansicht/ansicht.ts";
import { archivfassungZu, hatArchivfassung } from "../archivfassung/archivfassung.ts";
import type { Angemeldet } from "../auth.ts";
import { laden } from "../dokumente/dokumente.ts";
import { fuerDokument } from "../loeschung/loeschung.ts";
import { istPdfFehler, oberflaechenLeser, pdfMeldung } from "../pdf/leser.ts";
import { fehlerMerker } from "../pdf/merker.ts";
import { type App, type AppUmgebung, Id } from "./gemeinsam.ts";

/*
 * Seiten eines PDFs für die Vorschau (docs/dokument.md#vorschau): Zahl und Größe, jede Seite als Bild und ihr Text mit
 * der Lage jedes Worts. Der Browser bekommt so nie das PDF selbst, nur Bilder und Text; gelesen wird es im
 * Arbeitsprozess des Lesers (server/pdf/leser.ts). Wer das Dokument sehen darf, entscheidet vorher die Middleware.
 */

/** Feste Breiten der Seitenbilder in Pixeln: 200 für die Miniaturen, die anderen für die Vorschau (srcset) */
export const BREITEN = [200, 600, 900, 1200, 1800] as const;
const Breite = z.coerce
  .number()
  .refine((b): b is (typeof BREITEN)[number] => (BREITEN as readonly number[]).includes(b))
  .default(200);
const SeitenNummer = z.coerce.number().int().min(1).max(100_000);
/** Welches PDF: das Original, die durchsuchbare Fassung eines Scans oder die Ansicht einer Office-Datei */
const Fassung = z.enum(["original", "archivfassung", "ansicht"]).default("original");

/** So viele Aufträge einer Person dürfen zugleich laufen oder warten; der Leser arbeitet einen nach dem anderen ab */
const MAX_JE_PERSON = 60;

type Anfrage = Context<{ Variables: { nutzer: Angemeldet } }>;
type Ablehnung = { status: 400 | 404 | 409 | 410 | 422 | 503; fehler: string; code?: PdfErrorCode };
const ablehnung = (status: Ablehnung["status"], fehler: string, code?: PdfErrorCode): Ablehnung => ({
  status,
  fehler,
  code,
});

/** Die Datei fehlt im Speicher oder ihr Hash passt nicht mehr */
const DATEI_FEHLT = Symbol("Datei fehlt");

/**
 * busy und was am Server liegt: 503, gleich noch einmal. Was am Dokument liegt (Passwort, beschädigt, zu groß, Zeit,
 * Speicher): 422. Eine Seite, die es nicht gibt: 404.
 */
function ausPdfFehler(code: PdfErrorCode): Ablehnung {
  if (code === "page") return ablehnung(404, pdfMeldung(code), code);
  if (code === "busy" || code === "closed" || code === "crashed") return ablehnung(503, pdfMeldung(code), code);
  return ablehnung(422, pdfMeldung(code), code);
}

export function seitenbilderRouten(app: App, umgebung: AppUmgebung) {
  const leser: PdfReader = umgebung.pdfLeser ?? oberflaechenLeser;
  const merker = fehlerMerker();
  const laufend = new Map<string, number>();

  const antworten = (c: Anfrage, a: Ablehnung) =>
    c.json({ fehler: a.fehler, ...(a.code ? { code: a.code } : {}) }, a.status, {
      ...(a.status === 503 ? { "Retry-After": "5" } : {}),
    });

  /** Das PDF zur Anfrage als Quelle für den Leser; geladen wird es erst, wenn der Arbeitsprozess es nicht mehr hält */
  async function quelleZu(c: Anfrage): Promise<PdfSource | Ablehnung> {
    const id = Id.safeParse(c.req.param("id"));
    const fassung = Fassung.safeParse(c.req.query("fassung"));
    if (!fassung.success) return ablehnung(400, "Ungültige Fassung");
    const dokument = id.success ? await laden(umgebung.db, id.data) : null;
    if (!dokument) return ablehnung(404, "Nicht gefunden");
    if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm)
      return ablehnung(410, "Das Dokument ist gelöscht");
    const oderFehlt = (bytes: Uint8Array | Buffer | null) => {
      if (!bytes) throw DATEI_FEHLT;
      return new Uint8Array(bytes);
    };
    if (fassung.data === "archivfassung")
      return (await hatArchivfassung(umgebung.db, dokument.id))
        ? {
            key: `archivfassung:${dokument.id}`,
            load: async () => oderFehlt(await archivfassungZu(umgebung.db, dokument.id)),
          }
        : ablehnung(404, "Keine Archivfassung");
    if (fassung.data === "ansicht")
      return (await hatAnsicht(umgebung.db, dokument.id))
        ? { key: `ansicht:${dokument.id}`, load: async () => oderFehlt(await ansichtZu(umgebung.db, dokument.id)) }
        : ablehnung(404, "Keine Ansicht");
    if (dokument.mimeType !== "application/pdf") return ablehnung(404, "Kein PDF");
    return {
      key: dokument.sha256,
      load: async () => oderFehlt(await umgebung.speicher.laden(dokument.sha256).catch(() => null)),
    };
  }

  /**
   * Führt einen Auftrag am Leser aus. Was an diesem Dokument schon gescheitert ist, scheitert sofort wieder (Merker);
   * wer schon MAX_JE_PERSON Aufträge offen hat, bekommt 503, damit eine Person nicht die ganze Schlange füllt.
   */
  async function lesen<T>(
    c: Anfrage,
    auftrag: string,
    arbeit: (quelle: PdfSource) => Promise<T>,
  ): Promise<T | Ablehnung> {
    const quelle = await quelleZu(c);
    if ("status" in quelle) return quelle;
    const schluessel = `${quelle.key}:${auftrag}`;
    const bekannt = merker.bekannt([quelle.key, schluessel]);
    if (bekannt) return ausPdfFehler(bekannt);
    const person = c.get("nutzer").id;
    const offen = laufend.get(person) ?? 0;
    if (offen >= MAX_JE_PERSON) return ausPdfFehler("busy");
    laufend.set(person, offen + 1);
    try {
      return await arbeit(quelle);
    } catch (err) {
      if (err === DATEI_FEHLT) return ablehnung(409, "Die Datei fehlt oder wurde verändert");
      if (!istPdfFehler(err)) throw err;
      // Passwort, beschädigt, zu groß gelten für das ganze Dokument; Zeit und Speicher für diesen einen Auftrag. Was
      // mit 503 („gleich noch einmal“) antwortet, bleibt ungemerkt: Der nächste Versuch soll den Leser erreichen
      const antwort = ausPdfFehler(err.code);
      const ganz = err.code === "unreadable" || err.code === "password" || err.code === "too-large";
      if (antwort.status !== 503) merker.merken(ganz ? quelle.key : schluessel, err.code);
      return antwort;
    } finally {
      const rest = (laufend.get(person) ?? 1) - 1;
      if (rest > 0) laufend.set(person, rest);
      else laufend.delete(person);
    }
  }

  app.get("/api/dokumente/:id/seiten", async (c) => {
    const r = await lesen(c, "info", (quelle) => leser.info(quelle));
    if ("status" in r) return antworten(c, r);
    return c.json({ anzahl: r.pages, groessen: r.sizes.map((s) => ({ breite: s.width, hoehe: s.height })) });
  });

  /** Eine Seite als Bild (PNG oder JPEG) in einer der festen Breiten, mit ihrer Drehung im PDF */
  app.get("/api/dokumente/:id/seiten/:nr", async (c) => {
    const nr = SeitenNummer.safeParse(c.req.param("nr"));
    if (!nr.success) return c.json({ fehler: "Ungültige Seite" }, 400);
    const breite = Breite.safeParse(c.req.query("breite"));
    if (!breite.success) return c.json({ fehler: `breite: eine von ${BREITEN.join(", ")}` }, 400);
    const r = await lesen(c, `bild:${nr.data}:${breite.data}`, (quelle) =>
      leser.pageImage(quelle, nr.data, breite.data),
    );
    if ("status" in r) return antworten(c, r);
    return c.body(new Uint8Array(r.bytes), 200, {
      "Content-Type": r.type,
      // Nur im Browser der angemeldeten Person; eine Stunde, damit eine Löschung bald greift
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    });
  });

  /** Der Text einer Seite: Zeilen aus Wörtern mit ihrer Lage in Punkt, für die Textebene über dem Bild */
  app.get("/api/dokumente/:id/seiten/:nr/text", async (c) => {
    const nr = SeitenNummer.safeParse(c.req.param("nr"));
    if (!nr.success) return c.json({ fehler: "Ungültige Seite" }, 400);
    const r = await lesen(c, `text:${nr.data}`, (quelle) => leser.pageText(quelle, nr.data));
    if ("status" in r) return antworten(c, r);
    return c.json(r, 200, { "Cache-Control": "private, max-age=3600" });
  });
}
