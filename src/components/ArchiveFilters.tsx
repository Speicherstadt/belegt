import { useQuery } from "@tanstack/react-query";
import type { ArchiveView } from "../../shared/archive-view.ts";
import { api, type Gruppe } from "../lib/api.ts";
import { operationKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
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

/** Die Filter des Archivs: Aufbewahrung, Ordnung, Zeitraum und Mail */
export function ArchiveFilters({
  ansicht,
  setAnsicht,
}: {
  ansicht: ArchiveView;
  setAnsicht: (a: ArchiveView) => void;
}) {
  const { gruppe } = ansicht;
  const status = useQuery({ queryKey: operationKeys.status, queryFn: api.status });
  const gruppenFilter = status.data?.erechnungPruefung || gruppe === UNGUELTIG.gruppe ? [...FILTER, UNGUELTIG] : FILTER;
  return (
    <>
      <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
        <legend className="sr-only">{m.archive_filter_label()}</legend>
        {gruppenFilter.map((f) => (
          <button
            key={f.gruppe}
            type="button"
            aria-pressed={gruppe === f.gruppe}
            onClick={() => setAnsicht({ ...ansicht, gruppe: f.gruppe })}
            className="inline-flex h-8 items-center gap-2 rounded-full border border-border px-3 font-medium text-sm hover:bg-subtle aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-onprimary"
          >
            {PUNKT[f.gruppe] && <span aria-hidden="true" className={`size-2 rounded-full ${PUNKT[f.gruppe]}`} />}
            {f.label()}
          </button>
        ))}
      </fieldset>
      <OrderFilter filter={ansicht} onChange={(f) => setAnsicht({ ...ansicht, ...f })} />
      <div className="flex flex-wrap items-end gap-3">
        {/* Mail zuerst: So steht seine Fläche immer am linken Rand und passt auch aufs Handy */}
        <MailFilter filter={ansicht} onChange={(f) => setAnsicht({ ...ansicht, ...f })} />
        <DateFilter filter={ansicht} onChange={(f) => setAnsicht({ ...ansicht, ...f })} />
      </div>
    </>
  );
}
