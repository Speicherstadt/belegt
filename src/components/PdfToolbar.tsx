import { nextZoom } from "@speicherstadt/pdf/view";
import { Minus, Plus, RotateCw } from "lucide-react";
import { m } from "../paraglide/messages.js";

const basis =
  "flex h-8 pointer-coarse:h-11 min-w-8 pointer-coarse:min-w-11 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg";
/** Am Ende der Stufen blass; die Stufe selbst bleibt in voller Farbe, sie zeigt den Zoom auch bei 100 % */
const knopf = `${basis} aria-disabled:opacity-50 aria-disabled:hover:bg-transparent`;

/**
 * Leiste über den Seiten (DESIGN.md, Seitenansicht): links „Seite x von n“, rechts Herauszoomen, die Stufe (ein Klick
 * passt auf die Breite ein), Heranzoomen und Drehen. Am Ende der Stufen sind die Knöpfe `aria-disabled` statt
 * `disabled`: Einem gesperrten Knopf nimmt der Browser den Fokus, und wer mit der Tastatur bis ans Ende zoomt, stünde
 * danach auf der Seite.
 */
export function PdfToolbar({
  aktuell,
  anzahl,
  zoom,
  onZoom,
  onDrehen,
}: {
  aktuell: number;
  anzahl: number;
  zoom: number;
  onZoom: (zoom: number) => void;
  onDrehen: () => void;
}) {
  const kleiner = nextZoom(zoom, -1);
  const groesser = nextZoom(zoom, 1);
  const prozent = String(Math.round(zoom * 100));
  const zoomen = (auf: number) => {
    if (auf !== zoom) onZoom(auf);
  };
  return (
    <fieldset
      aria-label={m.pdf_toolbar_label()}
      className="m-0 flex min-w-0 shrink-0 items-center justify-between gap-2 border-0 p-0"
    >
      <span className="text-muted text-sm tabular-nums">
        {m.pdf_page_status({ aktuell: String(aktuell), anzahl: String(anzahl) })}
      </span>
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          className={knopf}
          aria-label={m.pdf_zoom_out()}
          aria-disabled={kleiner === zoom}
          onClick={() => zoomen(kleiner)}
        >
          <Minus aria-hidden className="size-4" />
        </button>
        <button
          type="button"
          className={`${basis} px-2 text-sm tabular-nums`}
          aria-label={m.pdf_zoom_fit({ prozent })}
          title={m.pdf_zoom_fit_hint()}
          aria-disabled={zoom === 1}
          onClick={() => zoomen(1)}
        >
          {m.pdf_zoom_value({ prozent })}
        </button>
        <button
          type="button"
          className={knopf}
          aria-label={m.pdf_zoom_in()}
          aria-disabled={groesser === zoom}
          onClick={() => zoomen(groesser)}
        >
          <Plus aria-hidden className="size-4" />
        </button>
        <button
          type="button"
          className={knopf}
          aria-label={m.pdf_rotate()}
          title={m.pdf_rotate_hint()}
          onClick={onDrehen}
        >
          <RotateCw aria-hidden className="size-4" />
        </button>
      </div>
    </fieldset>
  );
}
