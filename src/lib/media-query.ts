import { useSyncExternalStore } from "react";

/** Ob eine Medienabfrage gerade zutrifft; für den Fall, dass sich der Aufbau ändert und nicht nur das Aussehen */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    () => window.matchMedia(query).matches,
  );
}
