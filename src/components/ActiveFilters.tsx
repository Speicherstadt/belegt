import { type RefObject, useRef } from "react";
import { activeFilters } from "../lib/active-filters.ts";
import type { ListenFilter } from "../lib/api.ts";
import { LEERER_FILTER } from "../lib/ordnung.ts";
import { useCorrespondents, useDocumentTypes, useFields, useTags } from "../lib/queries.ts";
import { m } from "../paraglide/messages.js";

/** Die Marken zum Filter mit den Namen aus den Stammdaten */
export function useActiveFilters(filter: ListenFilter) {
  const tags = useTags().data;
  const correspondents = useCorrespondents().data;
  const documentTypes = useDocumentTypes().data;
  const fields = useFields().data;
  return activeFilters(filter, { tags, correspondents, documentTypes, fields });
}

/**
 * Was gerade filtert, als Marken: sichtbar auch bei zugeklappten Filtern, jede mit × einzeln zu entfernen. Der Fokus
 * geht dabei auf die Nachbarmarke, bei der letzten auf den Knopf „Filter“, statt mit der Marke zu verschwinden
 */
export function ActiveFilters({
  filter,
  onChange,
  toggle,
  resettable,
}: {
  filter: ListenFilter;
  onChange: (f: ListenFilter) => void;
  toggle: RefObject<HTMLButtonElement | null>;
  /** Ohne „Filter zurücksetzen“, wenn die leere Liste den Knopf schon als Hauptaktion zeigt */
  resettable: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const active = useActiveFilters(filter);
  if (!active.length) return null;
  const remove = (index: number) => {
    const buttons = list.current?.querySelectorAll("button") ?? [];
    (buttons[index + 1] ?? buttons[index - 1] ?? toggle.current)?.focus();
    onChange({ ...filter, ...active[index]!.without });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <ul ref={list} aria-label={m.filter_active_label()} className="m-0 flex min-w-0 list-none flex-wrap gap-2 p-0">
        {active.map((a, i) => (
          <li key={a.key} className="min-w-0 max-w-full">
            <button
              type="button"
              onClick={() => remove(i)}
              aria-label={m.filter_choice_clear({ name: a.label })}
              className="flex h-8 max-w-full items-center gap-2 rounded-full border border-border bg-subtle px-3 hover:border-fg"
            >
              <span className="truncate">{a.label}</span>
              <span aria-hidden="true">×</span>
            </button>
          </li>
        ))}
      </ul>
      {filter.tags.length > 1 && filter.tagModus === "einer" && (
        <span className="text-muted">{m.filter_chip_any_tag()}</span>
      )}
      {resettable && (
        <button
          type="button"
          onClick={() => {
            toggle.current?.focus();
            onChange({ ...filter, ...LEERER_FILTER });
          }}
          className="h-8 rounded-md px-2 font-medium underline-offset-2 hover:underline"
        >
          {m.archive_reset_filter()}
        </button>
      )}
    </div>
  );
}
