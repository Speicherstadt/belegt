import { useEffect, useState } from "react";

/** Wert, der sich erst 300 ms nach der letzten Änderung ändert, etwa damit nicht jeder Tastendruck eine Anfrage schickt */
export function useDelayed<T>(value: T): T {
  const [delayed, setDelayed] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDelayed(value), 300);
    return () => clearTimeout(t);
  }, [value]);
  return delayed;
}
