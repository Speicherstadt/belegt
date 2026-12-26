import { useRef, useState } from "react";

/**
 * Hält den Wert eines Felds fest, solange jemand tippt, damit nicht jeder Tastendruck eine Anfrage schickt: typing beim
 * Tippen aufrufen, 300 ms nach dem letzten Mal gilt der neue Wert, mit typed sofort. Ändert sich der Wert anders, etwa
 * durch einen Klick auf einen Filter, gilt er gleich.
 */
export function useTypingPause<T>(value: T): { settled: T; typing: () => void; typed: () => void } {
  const [held, setHeld] = useState<{ value: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const typed = () => {
    clearTimeout(timer.current);
    setHeld(null);
  };
  const typing = () => {
    clearTimeout(timer.current);
    setHeld((before) => before ?? { value });
    timer.current = setTimeout(typed, 300);
  };
  return { settled: held ? held.value : value, typing, typed };
}
