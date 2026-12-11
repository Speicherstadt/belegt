import { createTextLayer } from "@speicherstadt/pdf/text-layer";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiFehler, api, dateiUrl, type Fassung, SEITEN_BREITEN, seiteUrl } from "../lib/api.ts";
import { STANDARD_BREITE } from "../lib/vorschau.ts";
import { m } from "../paraglide/messages.js";
import { ErneutVersuchen, Meldung, meldungKnopf } from "./Meldung.tsx";

/** So viele Seiten zeigt die Ansicht zuerst und je Klick auf „Weitere Seiten zeigen“ mehr */
const SCHRITT = 20;
/** Ohne Angabe (Seiten jenseits der ersten 200): A4 hoch, in Punkt */
const A4 = { breite: 595, hoehe: 842 };
/** Die Vorschau ist auf großen Bildschirmen die linke von zwei Spalten, sonst so breit wie das Fenster */
const SIZES = "(min-width: 64rem) 58vw, 96vw";

/**
 * Was die Fehlerkarte sagt: Titel nach dem Grund, und ob ein neuer Versuch helfen kann. 409 heißt, die Datei fehlt im
 * Speicher oder ihr Hash stimmt nicht mehr (server/http/seitenbilder.ts): Dann darf die Karte nicht sagen, das
 * Original liege unverändert im Archiv.
 */
function fehlerText(fehler: unknown): { was: string; nochmal: boolean; fehlt?: boolean } {
  const code = fehler instanceof ApiFehler ? fehler.code : undefined;
  if (fehler instanceof ApiFehler && fehler.status === 409)
    return { was: m.pdf_error_missing(), nochmal: false, fehlt: true };
  if (code === "password") return { was: m.pdf_error_password(), nochmal: false };
  if (code === "unreadable") return { was: m.pdf_error_unreadable(), nochmal: false };
  if (code === "too-large") return { was: m.pdf_error_too_large(), nochmal: false };
  if (code === "timeout" || code === "memory") return { was: m.pdf_error_limit(), nochmal: false };
  if (fehler instanceof ApiFehler && fehler.status === 503) return { was: m.pdf_error_busy(), nochmal: true };
  return { was: m.pdf_error_other(), nochmal: true };
}

/**
 * Eine Seite: ihr Bild in der Breite, die der Bildschirm braucht (srcset), darüber unsichtbar der Text an seiner
 * Stelle, damit er sich markieren und kopieren lässt. Bild und Text lädt sie erst, wenn sie in Sichtweite kommt.
 */
function Page({
  dokumentId,
  fassung,
  nr,
  anzahl,
  groesse,
}: {
  dokumentId: string;
  fassung: Fassung;
  nr: number;
  anzahl: number;
  groesse: { breite: number; hoehe: number };
}) {
  const blatt = useRef<HTMLDivElement>(null);
  const [sichtbar, setSichtbar] = useState(false);
  const [versuch, setVersuch] = useState(0);
  const [kaputt, setKaputt] = useState(false);
  useEffect(() => {
    if (!blatt.current) return;
    const beobachter = new IntersectionObserver(
      (eintraege) => {
        if (!eintraege.some((e) => e.isIntersecting)) return;
        setSichtbar(true);
        beobachter.disconnect();
      },
      { rootMargin: "400px" },
    );
    beobachter.observe(blatt.current);
    return () => beobachter.disconnect();
  }, []);
  const text = useQuery({
    queryKey: ["seitentext", dokumentId, fassung, nr],
    queryFn: () => api.seitenText(dokumentId, nr, fassung),
    enabled: sichtbar,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  useEffect(() => {
    if (!text.data || !blatt.current) return;
    const ebene = createTextLayer(text.data);
    blatt.current.append(ebene.element);
    return () => ebene.element.remove();
  }, [text.data]);

  const adresse = (breite: (typeof SEITEN_BREITEN)[number]) => seiteUrl(dokumentId, nr, breite, fassung);
  return (
    <div
      ref={blatt}
      data-testid="pdf-seite"
      data-blatt
      style={{ aspectRatio: `${groesse.breite} / ${groesse.hoehe}` }}
      className="relative w-full shrink-0 overflow-hidden bg-white text-black shadow-sm"
    >
      {sichtbar && !kaputt && (
        <img
          key={versuch}
          src={adresse(STANDARD_BREITE)}
          srcSet={SEITEN_BREITEN.map((b) => `${adresse(b)} ${b}w`).join(", ")}
          sizes={SIZES}
          alt={m.pdf_page_alt({ nr: String(nr), anzahl: String(anzahl) })}
          decoding="async"
          draggable={false}
          onError={() => setKaputt(true)}
          className="block size-full select-none"
        />
      )}
      {/* Über der Textebene, die nach dem Bild ins Blatt kommt: sonst fängt sie jeden Klick auf den Knopf ab */}
      {kaputt && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm">
          <p className="m-0">{m.pdf_page_error({ nr: String(nr) })}</p>
          <ErneutVersuchen
            onClick={() => {
              // Der Knopf verschwindet mit dem neuen Versuch: Der Fokus bleibt im Bereich der Seiten (WCAG 2.4.3)
              blatt.current?.closest("section")?.focus();
              setKaputt(false);
              setVersuch((v) => v + 1);
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Die Seiten eines PDFs als Bilder mit markierbarem Text (DESIGN.md, Seitenansicht). Das PDF selbst erreicht den
 * Browser nie: Der Server liest es in einem eigenen Prozess und liefert Bilder und Text (docs/dokument.md#vorschau).
 * Lässt es sich nicht lesen, steht statt der Seiten eine Meldung mit dem Grund und dem Download des Originals.
 */
export function PdfPages({
  dokumentId,
  fassung = "original",
  className = "",
}: {
  dokumentId: string;
  fassung?: Fassung;
  /** Höhe und Rand des Bereichs, in dem die Seiten scrollen */
  className?: string;
}) {
  const [gezeigt, setGezeigt] = useState(SCHRITT);
  const bereich = useRef<HTMLElement>(null);
  const seiten = useQuery({
    queryKey: ["seiten", dokumentId, fassung],
    queryFn: () => api.seiten(dokumentId, fassung),
    retry: false,
  });
  if (seiten.isPending) return <p className="m-0 text-muted text-sm">{m.loading()}</p>;
  if (seiten.error) {
    const { was, nochmal, fehlt } = fehlerText(seiten.error);
    if (fehlt)
      return (
        <Meldung eingebettet was={was} verloren={m.pdf_error_missing_do()}>
          {null}
        </Meldung>
      );
    return (
      <Meldung eingebettet was={was} verloren={nochmal ? m.pdf_error_safe_retry() : m.pdf_error_safe()}>
        {nochmal ? (
          <ErneutVersuchen onClick={() => void seiten.refetch()} />
        ) : (
          <a href={dateiUrl(dokumentId)} className={meldungKnopf}>
            {m.pdf_error_download()}
          </a>
        )}
      </Meldung>
    );
  }
  const { anzahl, groessen = [] } = seiten.data;
  const nummern = Array.from({ length: Math.min(anzahl, gezeigt) }, (_, i) => i + 1);
  return (
    <section
      ref={bereich}
      aria-label={m.pdf_pages_label()}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: ein scrollbarer Bereich muss per Tastatur erreichbar sein (axe: scrollable-region-focusable)
      tabIndex={0}
      className={`flex flex-col gap-3 overflow-y-auto ${className}`}
    >
      {nummern.map((nr) => (
        <Page
          key={nr}
          dokumentId={dokumentId}
          fassung={fassung}
          nr={nr}
          anzahl={anzahl}
          groesse={groessen[nr - 1] ?? A4}
        />
      ))}
      {anzahl > gezeigt && (
        <button
          type="button"
          onClick={() => {
            // Zeigt der Klick die letzten Seiten, verschwindet der Knopf: Der Fokus bleibt dann im Bereich (WCAG 2.4.3)
            if (anzahl <= gezeigt + SCHRITT) bereich.current?.focus();
            setGezeigt((g) => g + SCHRITT);
          }}
          className="h-10 pointer-coarse:h-11 shrink-0 self-center rounded-md border border-border bg-bg px-4 font-medium text-sm hover:bg-subtle"
        >
          {m.pdf_more_pages({ anzahl: String(anzahl - gezeigt) })}
        </button>
      )}
    </section>
  );
}
