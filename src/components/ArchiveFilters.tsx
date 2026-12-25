import { useQuery } from "@tanstack/react-query";
import { SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ArchiveView } from "../../shared/archive-view.ts";
import { api, type Gruppe, type ListenFilter } from "../lib/api.ts";
import { operationKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { ActiveFilters, useActiveFilters } from "./ActiveFilters.tsx";
import { DateFilter } from "./DateFilter.tsx";
import { MailFilter } from "./MailFilter.tsx";
import { OrderFilter } from "./OrderFilter.tsx";
import { PUNKT } from "./Symbole.tsx";

const FILTER: { gruppe: Gruppe; label: () => string }[] = [
  { gruppe: "alle", label: () => m.filter_all() },
  { gruppe: "pflicht", label: () => m.filter_required() },
  { gruppe: "freiwillig", label: () => m.filter_voluntary() },
  { gruppe: "frei", label: () => m.filter_free() },
  { gruppe: "offen", label: () => m.filter_open() },
  { gruppe: "loeschbar", label: () => m.filter_deletable() },
  { gruppe: "geloescht", label: () => m.filter_deleted() },
];
/** Nur mit eingerichtetem Prüfdienst (VALIDATOR_URL) */
const UNGUELTIG = { gruppe: "erechnung_ungueltig" as const, label: () => m.filter_einvoice_invalid() };

const PILL =
  "inline-flex h-8 shrink-0 items-center gap-2 rounded-full border border-border px-3 font-medium text-sm hover:bg-subtle aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-onprimary";

/** Schnellfilter nach Aufbewahrung: am Handy eine Zeile, die waagrecht scrollt, sonst umbrechend */
function QuickFilters({ gruppe, onChange }: { gruppe: Gruppe; onChange: (g: Gruppe) => void }) {
  const row = useRef<HTMLFieldSetElement>(null);
  const status = useQuery({ queryKey: operationKeys.status, queryFn: api.status });
  const filters = status.data?.erechnungPruefung || gruppe === UNGUELTIG.gruppe ? [...FILTER, UNGUELTIG] : FILTER;
  // Der gewählte Filter steht in der Zeile sichtbar, auch wenn er aus der Adresse kommt; die Seite selbst scrollt nicht
  // biome-ignore lint/correctness/useExhaustiveDependencies: die gewählte Gruppe ist der Auslöser
  useEffect(() => {
    const pressed = row.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row.current && pressed) row.current.scrollLeft = pressed.offsetLeft - row.current.offsetLeft - 16;
  }, [gruppe]);
  return (
    <fieldset
      ref={row}
      className="m-0 flex min-w-0 gap-2 border-0 p-1 max-md:overflow-x-auto max-md:[scrollbar-width:none] md:flex-wrap"
    >
      <legend className="sr-only">{m.archive_filter_label()}</legend>
      {filters.map((f) => (
        <button
          key={f.gruppe}
          type="button"
          aria-pressed={gruppe === f.gruppe}
          onClick={() => onChange(f.gruppe)}
          className={PILL}
        >
          {PUNKT[f.gruppe] && <span aria-hidden="true" className={`size-2 rounded-full ${PUNKT[f.gruppe]}`} />}
          {f.label()}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * Die Filter des Archivs: die Schnellfilter nach Aufbewahrung immer, alles Weitere (Tags, Korrespondent, Dokumenttyp,
 * Feld, Mail, Zeitraum) hinter dem Knopf „Filter“; was davon gilt, steht zugeklappt als Marken da
 */
export function ArchiveFilters({
  ansicht,
  setAnsicht,
  leer,
}: {
  ansicht: ArchiveView;
  setAnsicht: (a: ArchiveView) => void;
  /** Die Liste ist leer und zeigt selbst „Filter zurücksetzen“ */
  leer: boolean;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const count = useActiveFilters(ansicht).length;
  const change = (f: ListenFilter) => setAnsicht({ ...ansicht, ...f });
  return (
    <div className="flex flex-col gap-3">
      <div className="-mx-1 flex items-center gap-1 md:items-start">
        <QuickFilters gruppe={ansicht.gruppe} onChange={(gruppe) => setAnsicht({ ...ansicht, gruppe })} />
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          onClick={() => setOpen(!open)}
          className="m-1 flex h-8 shrink-0 items-center gap-2 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle aria-expanded:bg-subtle"
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          {m.filter_toggle()}
          {!!count && (
            <>
              <span aria-hidden="true" className="rounded-full bg-primary px-1.5 text-onprimary text-xs tabular-nums">
                {count}
              </span>
              <span className="sr-only">{m.filter_toggle_active({ anzahl: String(count) })}</span>
            </>
          )}
        </button>
      </div>
      {open && (
        <section
          id={panel}
          aria-label={m.filter_toggle()}
          className="flex flex-col gap-3 rounded-lg border border-border p-3"
        >
          <OrderFilter filter={ansicht} onChange={change} />
          <div className="flex gap-3 max-md:flex-col md:flex-wrap md:items-end">
            {/* Mail zuerst: So steht seine Fläche immer am linken Rand */}
            <MailFilter filter={ansicht} onChange={change} />
            <DateFilter filter={ansicht} onChange={change} />
          </div>
        </section>
      )}
      <ActiveFilters filter={ansicht} onChange={change} toggle={toggle} resettable={!leer} />
    </div>
  );
}
