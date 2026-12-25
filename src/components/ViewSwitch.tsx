import { Grid3x3, LayoutGrid, List } from "lucide-react";
import { m } from "../paraglide/messages.js";

export type Darstellung = "liste" | "kacheln" | "kompakt";
const DARSTELLUNG = "belegt.darstellung.liste";

/** Liste, Kacheln oder kompakte Kacheln, je Browser gemerkt; ohne Speicher (privates Fenster) die Liste */
export function gemerkteDarstellung(): Darstellung {
  try {
    const wert = localStorage.getItem(DARSTELLUNG);
    return wert === "kacheln" || wert === "kompakt" ? wert : "liste";
  } catch {
    return "liste";
  }
}

export function darstellungMerken(d: Darstellung) {
  try {
    localStorage.setItem(DARSTELLUNG, d);
  } catch {}
}

const VIEWS = [
  { view: "liste", label: () => m.view_list(), Icon: List },
  { view: "kacheln", label: () => m.view_grid(), Icon: LayoutGrid },
  { view: "kompakt", label: () => m.view_compact(), Icon: Grid3x3 },
] as const;

/** Umschalter der Darstellung; am Handy nur Symbole, der Name bleibt für Screenreader */
export function ViewSwitch({ view, onChange }: { view: Darstellung; onChange: (d: Darstellung) => void }) {
  return (
    <fieldset className="m-0 flex gap-1 border-0 p-0">
      <legend className="sr-only">{m.view_label()}</legend>
      {VIEWS.map(({ view: v, label, Icon }) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          title={label()}
          onClick={() => onChange(v)}
          className="flex h-9 items-center rounded-md border border-border px-2.5 font-medium text-sm hover:bg-subtle aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-onprimary sm:px-3"
        >
          <Icon aria-hidden="true" className="size-4 sm:hidden" />
          <span className="max-sm:sr-only">{label()}</span>
        </button>
      ))}
    </fieldset>
  );
}
