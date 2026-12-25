import { type RefObject, useEffect, useRef } from "react";
import type { Art } from "../lib/api.ts";
import { ARTEN } from "../lib/arten.ts";
import { isTyping, mayEnterSubmit } from "../lib/keyboard.ts";

/**
 * Tasten im Schnellmodus des Eingangs: 1 bis 7 wählen die Art in der Reihenfolge der Auswahl, Enter ordnet ein und
 * öffnet das nächste Dokument (der Knopf „Einordnen und weiter“). Mit Strg, Alt oder Cmd gelten sie nicht. Beim Tippen
 * gelten die Ziffern nicht, damit Titel und Korrespondent tippbar bleiben. Enter ordnet nur aus dem Formular selbst ein
 * oder ohne Fokus auf einem Bedienelement: Ein eigenes Feld, die Tagsuche oder eine Karte haben ihr eigenes Enter.
 * Ein gehaltenes Enter (Tastenwiederholung) ordnet nichts ein: Es würde das nächste Dokument ungesehen einordnen (#74)
 */
export function useSchnellTasten(aktiv: boolean, form: RefObject<HTMLFormElement | null>, setArt: (a: Art) => void) {
  useEffect(() => {
    if (!aktiv) return;
    const taste = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || !form.current) return;
      const nummer = Number(e.key);
      if (!isTyping(e) && Number.isInteger(nummer) && nummer >= 1 && nummer <= ARTEN.length) {
        e.preventDefault();
        setArt(ARTEN[nummer - 1]!.art);
        return;
      }
      if (e.key === "Enter" && mayEnterSubmit(e, form.current)) {
        e.preventDefault();
        if (e.repeat) return;
        const weiter = form.current.querySelector<HTMLButtonElement>('button[value="weiter"]');
        form.current.requestSubmit(weiter ?? undefined);
      }
    };
    window.addEventListener("keydown", taste);
    return () => window.removeEventListener("keydown", taste);
  }, [aktiv, form, setArt]);
}

/**
 * Eine Sperre für das Absenden: `nehmen()` gibt sie einmal her, bis `frei()` sie zurückgibt. Sofort gesetzt, nicht erst mit
 * dem nächsten Rendern wie `isPending`: Zweimal Enter kurz nacheinander legte sonst zwei Versionen in der unveränderbaren
 * Historie an (#74)
 */
export function useSendeSperre() {
  const belegt = useRef(false);
  return {
    nehmen: () => {
      if (belegt.current) return false;
      belegt.current = true;
      return true;
    },
    frei: () => {
      belegt.current = false;
    },
  };
}
