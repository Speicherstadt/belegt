import { useEffect, useRef } from "react";

/**
 * Für eine Zeile, die waagrecht scrollt: Der gewählte Eintrag steht sichtbar darin, auch wenn er aus der Adresse kommt.
 * Nur die Zeile scrollt, nie die Seite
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
  return row;
}
