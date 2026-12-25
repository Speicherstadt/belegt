import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { Tag } from "../lib/api.ts";
import { usePopover } from "../lib/popover.ts";
import { m } from "../paraglide/messages.js";
import { FILTER_BUTTON } from "./ChoiceFilter.tsx";
import { feldKlasse } from "./FieldInput.tsx";

/**
 * Einen vorhandenen Tag zuweisen: Liste mit Suche, eine Wahl fügt ihn gleich hinzu. Kein natives select, denn dort löst
 * schon jede Pfeiltaste eine Änderung aus, und jede wäre ein Eintrag im Audit-Log
 */
export function TagAdd({ tags, onAdd }: { tags: Tag[]; onAdd: (id: string) => void }) {
  const { open, setOpen, frame } = usePopover();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const matches = tags.filter((t) => t.name.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    if (open) search.current?.focus();
  }, [open]);

  const add = (id: string) => {
    onAdd(id);
    setQuery("");
    // Der Eintrag verschwindet aus der Liste; der Fokus bleibt in der Suche für den nächsten Tag
    search.current?.focus();
  };
  const addOnly = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (matches.length === 1) add(matches[0]!.id);
  };

  return (
    <div ref={frame} className="relative text-sm">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={FILTER_BUTTON}>
        {m.order_tag_pick()}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="absolute top-10 left-0 z-20 flex w-72 max-w-full flex-col gap-2 rounded-lg border border-border bg-bg p-2 shadow-lg">
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={addOnly}
            placeholder={m.filter_tags_search()}
            aria-label={m.filter_tags_search()}
            className={feldKlasse}
          />
          <ul className="m-0 flex max-h-72 list-none flex-col overflow-y-auto p-0">
            {matches.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => add(t.id)}
                  className="w-full truncate rounded-md px-2 py-1.5 text-left hover:bg-subtle"
                >
                  {t.name}
                </button>
              </li>
            ))}
            {!matches.length && <li className="px-2 py-1.5 text-muted">{m.filter_tags_none()}</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
