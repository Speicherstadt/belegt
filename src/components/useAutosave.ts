import { useEffect, useRef, useState } from "react";
import { SAVED_NOT_LOGGED } from "../../shared/access-log.ts";
import type { FieldValue } from "../../shared/organization.ts";
import { ApiFehler, type Feld } from "../lib/api.ts";
import { orderErrorText } from "../lib/order-error.ts";
import { m } from "../paraglide/messages.js";
import { alsEingabe, ausEingabe } from "./FieldInput.tsx";

type Control = HTMLInputElement | HTMLSelectElement;

/** Warum sich der Text im Feld nicht speichern lässt; null, wenn er gültig ist */
function inputError(field: Feld, control: Control): string | null {
  if (field.typ === "datum") {
    // Beim Tippen ist der Wert leer (badInput) oder das Jahr erst zum Teil da („0020“)
    const partial = control.validity.badInput || (control.value !== "" && control.value < "1000");
    return partial ? m.order_field_invalid_date() : null;
  }
  if (control.validity.valid && ausEingabe(field, control.value) !== undefined) return null;
  return field.typ === "betrag" ? m.order_field_invalid_amount() : m.order_field_invalid();
}

/**
 * Ein Feld, das sich selbst speichert: hält Eingabe und gespeicherten Wert auseinander und speichert nur, was sich
 * wirklich geändert hat, denn jede Speicherung ist ein Eintrag im Audit-Log
 */
export function useAutosave(
  field: Feld,
  value: FieldValue | null,
  save: (value: FieldValue | null) => Promise<unknown>,
) {
  const form = useRef<HTMLFormElement>(null);
  /** Gespeicherter Wert und sein Text im Feld; leer bis zum ersten Rendern */
  const saved = useRef<{ value: FieldValue | null; text: string } | null>(null);
  const running = useRef<Promise<void> | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);

  const control = () => form.current?.elements.namedItem("wert") as Control | null | undefined;
  const dirty = () => {
    const c = control();
    return !!c && !!saved.current && (c.value !== saved.current.text || c.validity.badInput);
  };
  /** Zeigt den Wert in seiner festen Schreibweise; danach gilt das Feld als unverändert */
  const show = (next: FieldValue | null) => {
    const c = control();
    if (c) c.value = alsEingabe(field, next);
    saved.current = { value: next, text: c?.value ?? "" };
  };
  // Ein neuer Wert vom Server, etwa aus einem übernommenen Vorschlag, überschreibt nie, was hier jemand gerade tippt
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur ein neuer Wert ist der Auslöser
  useEffect(() => {
    if (!saved.current) saved.current = { value, text: control()?.value ?? "" };
    else if (value !== saved.current.value) {
      if (dirty()) saved.current = { value, text: alsEingabe(field, value) };
      else show(value);
    }
  }, [value]);

  const store = async (c: Control, next: FieldValue | null) => {
    const text = c.value;
    setState("saving");
    try {
      await save(next);
      setState("saved");
    } catch (e) {
      setError(orderErrorText(e as Error));
      setState("idle");
      // Gespeichert, nur nicht im Zugriffsprotokoll: der Wert gilt trotzdem
      if (!(e instanceof ApiFehler && e.code === SAVED_NOT_LOGGED)) return;
    }
    // Wer inzwischen weitertippt, behält seine Eingabe
    if (c.value === text) show(next);
    else saved.current = { value: next, text };
  };

  /** Speichert, wenn nötig; false, wenn danach etwas Ungespeichertes im Feld steht */
  const commit = async (): Promise<boolean> => {
    while (running.current) await running.current;
    const c = control();
    if (!c || !dirty()) return true;
    const invalid = inputError(field, c);
    setError(invalid);
    if (invalid) return false;
    const next = ausEingabe(field, c.value) ?? null;
    if (next === saved.current?.value) {
      show(next);
      return true;
    }
    running.current = store(c, next).finally(() => {
      running.current = null;
    });
    await running.current;
    return !dirty();
  };
  const edited = () => {
    setState("idle");
    setError(null);
  };
  return { form, state, error, dirty, commit, edited, focus: () => control()?.focus() };
}
