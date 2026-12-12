import { createTextLayer } from "@speicherstadt/pdf/text-layer";
import {
  currentPage,
  displayAspectRatio,
  imageDisplayWidth,
  isSideways,
  type Rotation,
  rotateClockwise,
  type ScrollAnchor,
  scrollAnchor,
  scrollToAnchor,
} from "@speicherstadt/pdf/view";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiFehler, api, dateiUrl, type Fassung, SEITEN_BREITEN, seiteUrl } from "../lib/api.ts";
import { STANDARD_BREITE } from "../lib/vorschau.ts";
import { m } from "../paraglide/messages.js";
import { ErneutVersuchen, Meldung, meldungKnopf } from "./Meldung.tsx";
import { PdfToolbar } from "./PdfToolbar.tsx";

/** So viele Seiten zeigt die Ansicht zuerst und je Klick auf „Weitere Seiten zeigen“ mehr */
const SCHRITT = 20;
/** Ohne Angabe (Seiten jenseits der ersten 200): A4 hoch, in Punkt */
const A4 = { breite: 595, hoehe: 842 };
/** Bis die Breite des Bereichs gemessen ist: auf großen Bildschirmen die linke von zwei Spalten, sonst das Fenster */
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
 * Eine Seite: ihr Bild in der Breite, die Anzeige und Zoom brauchen (srcset), darüber unsichtbar der Text an seiner
 * Stelle, damit er sich markieren und kopieren lässt. Bild und Text lädt sie erst, wenn sie in Sichtweite kommt.
 * Gedreht wird nur die Ansicht: Die Fläche außen hat dann das umgekehrte Verhältnis, das Blatt dreht sich mittig darin.
 */
function Page({
  dokumentId,
  fassung,
  nr,
  anzahl,
  groesse,
  drehung,
  breite,
}: {
  dokumentId: string;
  fassung: Fassung;
  nr: number;
  anzahl: number;
  groesse: { breite: number; hoehe: number };
  drehung: Rotation;
  /** Breite einer aufrechten Seite in CSS-Pixeln beim jetzigen Zoom; null, bis der Bereich gemessen ist */
  breite: number | null;
}) {
  const aussen = useRef<HTMLDivElement>(null);
  const blatt = useRef<HTMLDivElement>(null);
  const { nah, war } = useNah(aussen);
  const [versuch, setVersuch] = useState(0);
  const [kaputt, setKaputt] = useState(false);
  const text = useQuery({
    queryKey: ["seitentext", dokumentId, fassung, nr],
    queryFn: () => api.seitenText(dokumentId, nr, fassung),
    enabled: war,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  useEffect(() => {
    if (!text.data || !blatt.current) return;
    const ebene = createTextLayer(text.data);
    blatt.current.append(ebene.element);
    return () => ebene.element.remove();
  }, [text.data]);

  const size = { width: groesse.breite, height: groesse.hoehe };
  // Der Hinweis auf einem kaputten Blatt steht aufrecht, auch wenn die Ansicht gedreht ist
  const gedreht = kaputt ? 0 : drehung;
  // Zoom und Fensterbreite folgt das Bild nur in der Nähe des Sichtbaren: Sonst lüde ein Zoomschritt jede schon
  // gezeigte Seite eines langen PDFs neu, und die sichtbaren warteten dahinter
  const gewuenscht = breite === null ? null : imageDisplayWidth(breite, size, gedreht);
  const [bildbreite, setBildbreite] = useState(gewuenscht);
  if (nah && bildbreite !== gewuenscht) setBildbreite(gewuenscht);

  const adresse = (b: (typeof SEITEN_BREITEN)[number]) => seiteUrl(dokumentId, nr, b, fassung);
  return (
    <Blatt aussen={aussen} blatt={blatt} size={size} drehung={gedreht}>
      {war && !kaputt && (
        <img
          key={versuch}
          src={adresse(STANDARD_BREITE)}
          srcSet={SEITEN_BREITEN.map((b) => `${adresse(b)} ${b}w`).join(", ")}
          sizes={bildbreite === null ? SIZES : `${bildbreite}px`}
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
    </Blatt>
  );
}

/**
 * Die Fläche der Seite im Verhältnis, wie sie gedreht dasteht, und darin mittig das Blatt, das sich dreht. Bild,
 * Textebene und Hinweis liegen im Blatt und drehen mit.
 */
function Blatt({
  aussen,
  blatt,
  size,
  drehung,
  children,
}: {
  aussen: RefObject<HTMLDivElement | null>;
  blatt: RefObject<HTMLDivElement | null>;
  size: { width: number; height: number };
  drehung: Rotation;
  children: ReactNode;
}) {
  const aufrecht = size.width / size.height;
  return (
    <div
      ref={aussen}
      data-testid="pdf-seite"
      style={{ aspectRatio: String(displayAspectRatio(size, drehung)) }}
      className="relative w-full shrink-0 overflow-hidden bg-white shadow-sm"
    >
      <div
        ref={blatt}
        data-blatt
        style={{
          aspectRatio: String(aufrecht),
          // Auf der Seite liegend ist das Blatt so breit wie die Fläche hoch
          width: isSideways(drehung) ? `${aufrecht * 100}%` : "100%",
          transform: `translate(-50%, -50%) rotate(${drehung}deg)`,
        }}
        className="absolute top-1/2 left-1/2 text-black"
      >
        {children}
      </div>
    </div>
  );
}

/** `nah`: Das Blatt ist bis auf 400 Pixel an das Sichtbare herangekommen. `war`: Es war das schon einmal */
function useNah(element: RefObject<HTMLElement | null>): { nah: boolean; war: boolean } {
  const [stand, setStand] = useState({ nah: false, war: false });
  useEffect(() => {
    if (!element.current) return;
    const beobachter = new IntersectionObserver(
      (eintraege) => {
        const nah = eintraege.some((e) => e.isIntersecting);
        setStand((bisher) => (bisher.nah === nah ? bisher : { nah, war: bisher.war || nah }));
      },
      { rootMargin: "400px" },
    );
    beobachter.observe(element.current);
    return () => beobachter.disconnect();
  }, [element]);
  return stand;
}

/** Breite des Bereichs ohne Innenabstand, in CSS-Pixeln; null vor der ersten Messung */
function useInnenbreite(bereich: HTMLElement | null): number | null {
  const [breite, setBreite] = useState<number | null>(null);
  useEffect(() => {
    if (!bereich) return;
    const messen = () => {
      // Ausgehängt hat das Element keinen Stil mehr: Die Breite wäre keine Zahl
      if (!bereich.isConnected) return;
      const stil = getComputedStyle(bereich);
      setBreite(bereich.clientWidth - Number.parseFloat(stil.paddingLeft) - Number.parseFloat(stil.paddingRight));
    };
    const beobachter = new ResizeObserver(messen);
    beobachter.observe(bereich);
    return () => beobachter.disconnect();
  }, [bereich]);
  return breite;
}

/**
 * Zoom und Drehung der Ansicht. Beim Wechsel bleibt die Mitte des Sichtbaren stehen; steht die Ansicht am Anfang, bleibt
 * sie dort, damit der Kopf des Dokuments zu lesen ist.
 */
function useAnsicht(bereich: RefObject<HTMLElement | null>) {
  const [zoom, setZoom] = useState(1);
  const [drehung, setDrehung] = useState<Rotation>(0);
  const stelle = useRef<ScrollAnchor | null>(null);
  const merken = () => {
    if (bereich.current) stelle.current = scrollAnchor(bereich.current);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: läuft nach jedem Wechsel von Zoom oder Drehung, gelesen werden sie nicht
  useLayoutEffect(() => {
    const el = bereich.current;
    if (!el || !stelle.current) return;
    const ziel = scrollToAnchor(stelle.current, el);
    el.scrollLeft = ziel.scrollLeft;
    if (ziel.scrollTop !== null) el.scrollTop = ziel.scrollTop;
    stelle.current = null;
  }, [zoom, drehung]);
  return {
    zoom,
    drehung,
    zoomen: (auf: number) => {
      merken();
      setZoom(auf);
    },
    drehen: () => {
      merken();
      setDrehung(rotateClockwise);
    },
  };
}

/**
 * Die Seite, deren Oberkante über der Mitte des Sichtbaren liegt; ganz oben die erste und ganz unten die letzte. Klein
 * gezoomt oder quer ist ein Blatt niedriger als die Hälfte des Bereichs, dann käme die Oberkante der letzten nie über
 * die Mitte, und ganz oben zählte schon die zweite.
 */
function aktuelleSeite(el: HTMLElement): number {
  const oben = Array.from(el.querySelectorAll<HTMLElement>("[data-testid='pdf-seite']"), (seite) => seite.offsetTop);
  if (el.scrollTop <= 0) return 1;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) return Math.max(oben.length, 1);
  return currentPage(oben, el.scrollTop, el.clientHeight);
}

/** Statt der Seiten, wenn sich das PDF nicht zeigen lässt: der Grund und der Download oder ein neuer Versuch */
function SeitenFehler({ fehler, dokumentId, erneut }: { fehler: unknown; dokumentId: string; erneut: () => void }) {
  const { was, nochmal, fehlt } = fehlerText(fehler);
  if (fehlt)
    return (
      <Meldung eingebettet was={was} verloren={m.pdf_error_missing_do()}>
        {null}
      </Meldung>
    );
  return (
    <Meldung eingebettet was={was} verloren={nochmal ? m.pdf_error_safe_retry() : m.pdf_error_safe()}>
      {nochmal ? (
        <ErneutVersuchen onClick={erneut} />
      ) : (
        <a href={dateiUrl(dokumentId)} className={meldungKnopf}>
          {m.pdf_error_download()}
        </a>
      )}
    </Meldung>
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
  /** Höhe und Rand der Ansicht aus Leiste und Bereich, in dem die Seiten scrollen */
  className?: string;
}) {
  const [gezeigt, setGezeigt] = useState(SCHRITT);
  const bereich = useRef<HTMLElement | null>(null);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const setzen = useCallback((neu: HTMLElement | null) => {
    bereich.current = neu;
    setElement(neu);
  }, []);
  const innenbreite = useInnenbreite(element);
  const ansicht = useAnsicht(bereich);
  const [aktuell, setAktuell] = useState(1);
  const seiten = useQuery({
    queryKey: ["seiten", dokumentId, fassung],
    queryFn: () => api.seiten(dokumentId, fassung),
    retry: false,
  });
  if (seiten.isPending) return <p className="m-0 text-muted text-sm">{m.loading()}</p>;
  if (seiten.error)
    return <SeitenFehler fehler={seiten.error} dokumentId={dokumentId} erneut={() => void seiten.refetch()} />;
  const { anzahl, groessen = [] } = seiten.data;
  const nummern = Array.from({ length: Math.min(anzahl, gezeigt) }, (_, i) => i + 1);
  const aktuelleMessen = () => {
    if (bereich.current) setAktuell(aktuelleSeite(bereich.current));
  };
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <PdfToolbar
        aktuell={Math.min(aktuell, nummern.length)}
        anzahl={anzahl}
        zoom={ansicht.zoom}
        onZoom={ansicht.zoomen}
        onDrehen={ansicht.drehen}
      />
      <section
        ref={setzen}
        aria-label={m.pdf_pages_label()}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: ein scrollbarer Bereich muss per Tastatur erreichbar sein (axe: scrollable-region-focusable)
        tabIndex={0}
        onScroll={aktuelleMessen}
        className="relative min-h-0 flex-1 overflow-auto"
      >
        <div className="mx-auto flex flex-col gap-3" style={{ width: `${ansicht.zoom * 100}%` }}>
          {nummern.map((nr) => (
            <Page
              key={nr}
              dokumentId={dokumentId}
              fassung={fassung}
              nr={nr}
              anzahl={anzahl}
              groesse={groessen[nr - 1] ?? A4}
              drehung={ansicht.drehung}
              breite={innenbreite === null ? null : innenbreite * ansicht.zoom}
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
        </div>
      </section>
    </div>
  );
}
