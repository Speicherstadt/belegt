import { useRef, useState } from "react";

/**
 * Hält den Wert eines Felds fest, solange jemand tippt, damit nicht jeder Tastendruck eine Anfrage schickt: typing beim
 * Tippen aufrufen, 300 ms nach dem letzten Mal gilt der neue Wert, mit typed sofort. Ändert sich der Wert anders, etwa
 * durch einen Klick auf einen Filter, gilt er gleich.
 */
export function useTypingPause<T>(value: T): { settled: T; typing: (next: T) => void; typed: () => void } {
  const [held, setHeld] = useState<{ value: T; next: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const typed = () => {
    clearTimeout(timer.current);
    setHeld(null);
  };
  const typing = (next: T) => {
    clearTimeout(timer.current);
    setHeld((before) => ({ value: before ? before.value : value, next }));
    timer.current = setTimeout(typed, 300);
  };
  return { settled: held && Object.is(held.next, value) ? held.value : value, typing, typed };
}
