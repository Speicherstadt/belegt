import { type RefObject, useEffect, useRef, useState } from "react";

/**
 * Zustand eines aufklappbaren Filters: Ein Klick außerhalb des Rahmens und Escape schließen ihn. Escape gibt den Fokus
 * an den ersten Knopf im Rahmen zurück (der Auslöser), sonst fiele er mit der Fläche weg
 */
export function usePopover(): {
  open: boolean;
  setOpen: (open: boolean) => void;
  frame: RefObject<HTMLDivElement | null>;
} {
  const [open, setOpen] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      const inside = frame.current?.contains(e.target as Node);
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : inside) return;
      if (inside) frame.current?.querySelector("button")?.focus();
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return { open, setOpen, frame };
}
