import { useEffect, useRef } from "react";

/**
 * Für eine Zeile, die waagrecht scrollt: Der gewählte Eintrag steht sichtbar darin, auch wenn er aus der Adresse kommt,
 * ebenso ganz der Eintrag mit dem Fokus. Nur die Zeile scrollt, nie die Seite
 */
export function useScrollToActive<T extends HTMLElement>(active: string) {
  const row = useRef<T>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: die Wahl ist der Auslöser
  useEffect(() => {
    const chosen = row.current?.querySelector<HTMLElement>('[aria-pressed="true"], [aria-selected="true"]');
    if (!row.current || !chosen) return;
    const offset = chosen.getBoundingClientRect().left - row.current.getBoundingClientRect().left;
    row.current.scrollLeft += offset - 16;
  }, [active]);
  useEffect(() => {
    const list = row.current;
    const reveal = (e: FocusEvent) => {
      if (!list || !(e.target instanceof HTMLElement)) return;
      const entry = e.target.getBoundingClientRect();
      const view = list.getBoundingClientRect();
      list.scrollLeft += Math.max(0, entry.right - view.right) + Math.min(0, entry.left - view.left);
    };
    list?.addEventListener("focusin", reveal);
    return () => list?.removeEventListener("focusin", reveal);
  }, []);
  return row;
}
