import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { EMPTY_VIEW, viewToParams } from "../../shared/archive-view.ts";
import { useDelayed } from "../lib/use-delayed.ts";
import { m } from "../paraglide/messages.js";
import { GlobalSearchResults } from "./GlobalSearchResults.tsx";

/**
 * Suche in der Kopfzeile jeder Seite: schon beim Tippen Dokumente (Volltext) und passende Tags, Korrespondenten und
 * Dokumenttypen; ein Klick öffnet das Dokument oder das Archiv mit diesem Filter, Enter das Archiv mit der Suche.
 * Nach den Dokumenten fragt sie erst, wenn das Tippen kurz pausiert. „/“ springt hinein, Escape schließt
 */
export function GlobalSearch() {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [offen, setOffen] = useState(false);
  const feld = useRef<HTMLInputElement>(null);
  const rahmen = useRef<HTMLDivElement>(null);
  const suche = text.trim();
  const waiting = useDelayed(suche) !== suche;

  useEffect(() => {
    const taste = (e: KeyboardEvent) => {
      const tippt = e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]");
      if (e.key === "/" && !tippt && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        feld.current?.focus();
      }
    };
    const klick = (e: MouseEvent) => {
      if (!rahmen.current?.contains(e.target as Node)) setOffen(false);
    };
    window.addEventListener("keydown", taste);
    document.addEventListener("mousedown", klick);
    return () => {
      window.removeEventListener("keydown", taste);
      document.removeEventListener("mousedown", klick);
    };
  }, []);

  const fertig = () => {
    setOffen(false);
    setText("");
  };

  return (
    <div ref={rahmen} className="relative w-full max-w-md">
      <search>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!suche) return;
            fertig();
            void navigate({ to: "/archiv", search: viewToParams({ ...EMPTY_VIEW, suche }) });
          }}
        >
          <label className="flex h-9 items-center gap-2 rounded-md border border-border bg-bg px-3 text-sm focus-within:border-fg">
            <span aria-hidden="true" className="text-muted">
              ⌕
            </span>
            <input
              ref={feld}
              type="search"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setOffen(true);
              }}
              onFocus={() => setOffen(true)}
              onKeyDown={(e) => e.key === "Escape" && setOffen(false)}
              aria-label={m.global_search()}
              placeholder={m.global_search_placeholder()}
              className="min-w-0 flex-1 bg-transparent outline-none"
            />
            <kbd className="hidden rounded border border-border px-1.5 text-muted text-xs sm:inline">/</kbd>
          </label>
        </form>
      </search>
      {offen && suche.length >= 2 && <GlobalSearchResults suche={suche} waiting={waiting} fertig={fertig} />}
    </div>
  );
}
