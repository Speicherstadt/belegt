import type { PdfErrorCode, PdfReader, PdfSource } from "@speicherstadt/pdf";
import type { Context } from "hono";
import { z } from "zod";
import type { PageCount } from "../../shared/api/documents.ts";
import { archivfassungZu, hatArchivfassung } from "../archivfassung/archivfassung.ts";
import type { Angemeldet } from "../auth.ts";
import { laden } from "../dokumente/dokumente.ts";
import { fuerDokument } from "../loeschung/loeschung.ts";
import { createErrorCache, type ErrorCache } from "../pdf/error-cache.ts";
import { interactiveReader, isPdfError, pdfErrorMessage } from "../pdf/reader.ts";
import { createUserQueues } from "../pdf/user-queues.ts";
import { getPreview, hasPreview } from "../preview/preview.ts";
import { type App, type AppUmgebung, Id } from "./gemeinsam.ts";

/*
 * Seiten eines PDFs für die Vorschau (docs/dokument.md#vorschau): Zahl und Größe, jede Seite als Bild und ihr Text mit
 * der Lage jedes Worts. Der Browser bekommt so nie das PDF selbst, nur Bilder und Text; gelesen wird es im
 * Arbeitsprozess des Lesers (server/pdf/reader.ts). Wer das Dokument sehen darf, entscheidet vorher die Middleware.
 */

/** Feste Breiten der Seitenbilder in Pixeln: 200 für die Miniaturen, die anderen für die Vorschau (srcset) */
export const BREITEN = [200, 600, 900, 1200, 1800] as const;
const Breite = z.coerce
  .number()
  .refine((b): b is (typeof BREITEN)[number] => (BREITEN as readonly number[]).includes(b))
  .default(200);
const SeitenNummer = z.coerce.number().int().min(1).max(100_000);
/** Was gesucht wird: reiner Text, so lang wie der Leser ihn annimmt (README des Pakets) */
const Suchtext = z.string().min(1).max(256);
/** Welches PDF: das Original, die durchsuchbare Fassung eines Scans oder die Ansicht einer Office-Datei */
const Fassung = z.enum(["original", "archivfassung", "ansicht"]).default("original");

/** So viele Aufträge einer Person dürfen zugleich laufen oder warten; der Leser arbeitet einen nach dem anderen ab */
const MAX_JE_PERSON = 60;
/**
 * So viele Aufträge eines Dokuments dürfen an der Zeit- oder Speichergrenze scheitern, bevor das für das ganze Dokument
 * gilt: Ein PDF, dessen Seiten alle ewig rechnen, hielte den Leser sonst mit jeder Seite, Breite und jedem Text neu auf
 */
const MAX_GRENZEN_JE_DOKUMENT = 3;

type Anfrage = Context<{ Variables: { nutzer: Angemeldet } }>;
type Ablehnung = { status: 400 | 404 | 409 | 410 | 422 | 503; fehler: string; code?: PdfErrorCode };
const ablehnung = (status: Ablehnung["status"], fehler: string, code?: PdfErrorCode): Ablehnung => ({
  status,
  fehler,
  code,
});

/**
 * Bild und Text einer Seite sind der Inhalt des Dokuments: Der Browser behält sie nicht (README des Pakets). Mit einer
 * Frist (max-age) fragte er den Server so lange nicht mehr und zeigte sie auch nach dem Abmelden, nach dem Entzug des
 * Zugangs und nach der Löschung noch an
 */
const NICHT_MERKEN = "private, no-store";

/** Die Datei fehlt im Speicher oder ihr Hash passt nicht mehr */
const DATEI_FEHLT = Symbol("Datei fehlt");

/**
 * busy und was am Server liegt: 503, gleich noch einmal. Was am Dokument liegt (Passwort, beschädigt, zu groß, Zeit,
 * Speicher): 422. Eine Seite, die es nicht gibt: 404.
 */
function ausPdfFehler(code: PdfErrorCode): Ablehnung {
  if (code === "page") return ablehnung(404, pdfErrorMessage(code), code);
  if (code === "busy" || code === "closed" || code === "crashed") return ablehnung(503, pdfErrorMessage(code), code);
  return ablehnung(422, pdfErrorMessage(code), code);
}

/**
 * Hält fest, woran ein Auftrag scheiterte; was mit 503 („gleich noch einmal“) antwortet, kommt nicht hierher. Passwort,
 * beschädigt, zu groß gelten für das ganze Dokument; Zeit und Speicher für diesen einen Auftrag, vom dritten solchen
 * Auftrag an auch für das Dokument: Jeder kostet den Leser sonst wieder die volle Zeit.
 */
function grenzfallMerken(merker: ErrorCache, dokument: string, schluessel: string, code: PdfErrorCode) {
  const ganz = code === "unreadable" || code === "password" || code === "too-large";
  merker.record(ganz ? dokument : schluessel, code);
  if (!ganz && merker.record(`${dokument}:grenzen`, code) >= MAX_GRENZEN_JE_DOKUMENT) merker.record(dokument, code);
}

/** Das PDF zur Anfrage als Quelle für den Leser; geladen wird es erst, wenn der Arbeitsprozess es nicht mehr hält */
async function quelleZu(umgebung: AppUmgebung, c: Anfrage): Promise<PdfSource | Ablehnung> {
  const id = Id.safeParse(c.req.param("id"));
  const fassung = Fassung.safeParse(c.req.query("fassung"));
  if (!fassung.success) return ablehnung(400, "Ungültige Fassung");
  const dokument = id.success ? await laden(umgebung.db, id.data) : null;
  if (!dokument) return ablehnung(404, "Nicht gefunden");
  if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm) return ablehnung(410, "Das Dokument ist gelöscht");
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
    return (await hasPreview(umgebung.db, dokument.id))
      ? { key: `ansicht:${dokument.id}`, load: async () => oderFehlt(await getPreview(umgebung.db, dokument.id)) }
      : ablehnung(404, "Keine Ansicht");
  if (dokument.mimeType !== "application/pdf") return ablehnung(404, "Kein PDF");
  return {
    key: dokument.sha256,
    load: async () => oderFehlt(await umgebung.speicher.laden(dokument.sha256).catch(() => null)),
  };
}

export function seitenbilderRouten(app: App, umgebung: AppUmgebung) {
  const leser: PdfReader = umgebung.pdfLeser ?? interactiveReader;
  const merker = createErrorCache();
  const reihen = createUserQueues(MAX_JE_PERSON);

  const antworten = (c: Anfrage, a: Ablehnung) =>
    c.json({ fehler: a.fehler, ...(a.code ? { code: a.code } : {}) }, a.status, {
      ...(a.status === 503 ? { "Retry-After": "5" } : {}),
    });

  /**
   * Ein Auftrag am Leser, wenn die Person an der Reihe ist. Was bis dahin an diesem Dokument gescheitert ist, scheitert
   * sofort wieder (Merker), ohne den Leser zu erreichen.
   */
  async function ausfuehren<T>(
    quelle: PdfSource,
    schluessel: string,
    arbeit: (quelle: PdfSource) => Promise<T>,
  ): Promise<T | Ablehnung> {
    const bekannt = merker.find([quelle.key, schluessel]);
    if (bekannt) return ausPdfFehler(bekannt);
    try {
      return await arbeit(quelle);
    } catch (err) {
      if (err === DATEI_FEHLT) return ablehnung(409, "Die Datei fehlt oder wurde verändert");
      if (!isPdfError(err)) throw err;
      const antwort = ausPdfFehler(err.code);
      if (antwort.status !== 503) grenzfallMerken(merker, quelle.key, schluessel, err.code);
      return antwort;
    }
  }

  /**
   * Stellt einen Auftrag in die Reihe der Person (server/pdf/user-queues.ts): Vor dem Auftrag einer anderen Person steht beim
   * Leser höchstens einer von ihr. Wer schon MAX_JE_PERSON Aufträge offen hat, bekommt 503.
   */
  async function lesen<T>(
    c: Anfrage,
    auftrag: string,
    arbeit: (quelle: PdfSource) => Promise<T>,
  ): Promise<T | Ablehnung> {
    const quelle = await quelleZu(umgebung, c);
    if ("status" in quelle) return quelle;
    const schluessel = `${quelle.key}:${auftrag}`;
    const bekannt = merker.find([quelle.key, schluessel]);
    if (bekannt) return ausPdfFehler(bekannt);
    return reihen.enqueue(c.get("nutzer").id, () => ausfuehren(quelle, schluessel, arbeit)) ?? ausPdfFehler("busy");
  }

  app.get("/api/dokumente/:id/seiten", async (c) => {
    const r = await lesen(c, "info", (quelle) => leser.info(quelle));
    if ("status" in r) return antworten(c, r);
    return c.json({
      anzahl: r.pages,
      groessen: r.sizes.map((s) => ({ breite: s.width, hoehe: s.height })),
    } satisfies PageCount);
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
      "Cache-Control": NICHT_MERKEN,
      "X-Content-Type-Options": "nosniff",
    });
  });

  /** Der Text einer Seite: Zeilen aus Wörtern mit ihrer Lage in Punkt, für die Textebene über dem Bild */
  app.get("/api/dokumente/:id/seiten/:nr/text", async (c) => {
    const nr = SeitenNummer.safeParse(c.req.param("nr"));
    if (!nr.success) return c.json({ fehler: "Ungültige Seite" }, 400);
    const r = await lesen(c, `text:${nr.data}`, (quelle) => leser.pageText(quelle, nr.data));
    if ("status" in r) return antworten(c, r);
    return c.json(r, 200, { "Cache-Control": NICHT_MERKEN });
  });

  /**
   * Wo ein Text im Dokument steht: je Treffer die Seite und ein Kasten je Zeile, in Punkt. Gesucht wird ohne Rücksicht
   * auf Groß- und Kleinschreibung und Akzente in den ersten Seiten (maxPages des Lesers); truncated sagt, dass es mehr
   * geben kann. Die Treffer sind Inhalt des Dokuments wie sein Text: nicht im Cache des Browsers
   */
  app.get("/api/dokumente/:id/suche", async (c) => {
    const text = Suchtext.safeParse(c.req.query("q"));
    if (!text.success) return c.json({ fehler: "q: 1 bis 256 Zeichen" }, 400);
    const r = await lesen(c, `suche:${text.data}`, (quelle) => leser.search(quelle, text.data));
    if ("status" in r) return antworten(c, r);
    return c.json(r, 200, { "Cache-Control": NICHT_MERKEN });
  });
}
