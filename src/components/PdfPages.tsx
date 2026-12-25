import { createPdfViewer, type PdfViewerLabels } from "@speicherstadt/pdf/viewer";
import "@speicherstadt/pdf/viewer.css";
import { useEffect, useRef } from "react";
import { ACCESS_NOT_LOGGED } from "../../shared/access-log.ts";
import { ApiFehler, api, dateiUrl, type Fassung, SEITEN_BREITEN, seiteUrl } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";

/**
 * Was die Fehlerkarte sagt: Titel nach dem Grund, und ob ein neuer Versuch helfen kann. 409 heißt, die Datei fehlt im
 * Speicher oder ihr Hash stimmt nicht mehr (server/http/seitenbilder.ts): Dann darf die Karte nicht sagen, das
 * Original liege unverändert im Archiv, und bietet es nicht zum Download an.
 */
export function pdfErrorText(fehler: unknown): { message: string; retry: boolean; download?: boolean } {
  const code = fehler instanceof ApiFehler ? fehler.code : undefined;
  const sicher = (was: string) => ({ message: `${was}. ${m.pdf_error_safe()}`, retry: false });
  if (fehler instanceof ApiFehler && fehler.status === 409)
    return { message: `${m.pdf_error_missing()}. ${m.pdf_error_missing_do()}`, retry: false, download: false };
  if (code === "password") return sicher(m.pdf_error_password());
  if (code === "unreadable") return sicher(m.pdf_error_unreadable());
  if (code === "too-large") return sicher(m.pdf_error_too_large());
  if (code === "timeout" || code === "memory") return sicher(m.pdf_error_limit());
  // Der Download scheiterte am selben Grund
  if (code === ACCESS_NOT_LOGGED) return { message: m.access_log_not_logged(), retry: true, download: false };
  const was = fehler instanceof ApiFehler && fehler.status === 503 ? m.pdf_error_busy() : m.pdf_error_other();
  return { message: `${was}. ${m.pdf_error_safe_retry()}`, retry: true };
}

/** Die Wörter der Ansicht in der Sprache der Oberfläche */
function beschriftung(): Partial<PdfViewerLabels> {
  const zahl = (n: number) => String(n);
  return {
    toolbar: m.pdf_toolbar_label(),
    more: m.pdf_more(),
    pages: m.pdf_pages_label(),
    previousPage: m.pdf_previous_page(),
    nextPage: m.pdf_next_page(),
    pageNumber: m.pdf_page_number(),
    pageCount: (anzahl) => m.pdf_page_count({ anzahl: zahl(anzahl) }),
    zoomOut: m.pdf_zoom_out(),
    zoomIn: m.pdf_zoom_in(),
    fitWidth: m.pdf_fit_width(),
    zoomValue: (prozent) => m.pdf_zoom_value({ prozent: zahl(prozent) }),
    fitPage: m.pdf_fit_page(),
    rotate: m.pdf_rotate(),
    search: m.pdf_search(),
    previousMatch: m.pdf_previous_match(),
    nextMatch: m.pdf_next_match(),
    matchStatus: (aktuell, anzahl, mehr) =>
      (mehr ? m.pdf_match_status_more : m.pdf_match_status)({ aktuell: zahl(aktuell), anzahl: zahl(anzahl) }),
    noMatches: m.pdf_no_matches(),
    searching: m.pdf_searching(),
    download: m.pdf_download(),
    print: m.pdf_print(),
    loading: m.loading(),
    pageImage: (nr, anzahl) => m.pdf_page_alt({ nr: zahl(nr), anzahl: zahl(anzahl) }),
    pageError: (nr) => m.pdf_page_error({ nr: zahl(nr) }),
    retry: m.offline_retry(),
    documentError: `${m.pdf_error_other()}. ${m.pdf_error_safe_retry()}`,
    downloadInstead: m.pdf_error_download(),
  };
}

/**
 * Die Seiten eines PDFs als Bilder mit markierbarem Text, mit Leiste zum Blättern, Zoomen, Drehen, Suchen,
 * Herunterladen und Drucken (DESIGN.md, Seitenansicht; der Viewer aus @speicherstadt/pdf). Das PDF selbst erreicht den
 * Browser nie: Der Server liest es in einem eigenen Prozess und liefert Bilder, Text und Treffer
 * (docs/dokument.md#vorschau). Lässt es sich nicht lesen, steht statt der Seiten eine Meldung mit dem Grund.
 */
export function PdfPages({
  dokumentId,
  fassung = "original",
  className = "",
}: {
  dokumentId: string;
  fassung?: Fassung;
  /** Höhe und Rand der Ansicht aus Leiste und Bereich, in dem die Seiten scrollen */
  className?: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!element.current) return;
    const viewer = createPdfViewer(element.current, {
      source: {
        info: async () => {
          const { anzahl, groessen = [] } = await api.seiten(dokumentId, fassung);
          return { pages: anzahl, sizes: groessen.map((g) => ({ width: g.breite, height: g.hoehe })) };
        },
        imageUrl: (nr, breite) => seiteUrl(dokumentId, nr, breite as (typeof SEITEN_BREITEN)[number], fassung),
        imageWidths: SEITEN_BREITEN,
        text: (nr) => api.seitenText(dokumentId, nr, fassung),
        search: (text) => api.seitenSuche(dokumentId, text, fassung),
      },
      labels: beschriftung(),
      // Herunterladen steht schon im Kopf der Seite und an der Kachel: in der Leiste nicht, nur auf der Karte, wenn das PDF
      // nicht zu zeigen ist
      download: { url: dateiUrl(dokumentId) },
      toolbar: ["pages", "zoom", "fit", "rotate", "search", "print"],
      describeError: pdfErrorText,
    });
    return () => viewer.destroy();
  }, [dokumentId, fassung]);
  return <div ref={element} className={`pdf-ansicht ${className}`} />;
}
