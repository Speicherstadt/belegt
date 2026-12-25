import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { FieldValue } from "../../shared/organization.ts";
import { api, type Feld } from "../lib/api.ts";
import { feldLabel } from "../lib/ordnung.ts";
import { m } from "../paraglide/messages.js";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { FieldInput } from "./FieldInput.tsx";
import { useAutosave } from "./useAutosave.ts";

type FieldHandle = Pick<ReturnType<typeof useAutosave>, "dirty" | "commit" | "focus">;

/** Ein Feld mit seinem Stand („Speichert …“, „Gespeichert“) neben der Beschriftung und dem Fehler darunter */
function AutosaveField({
  field,
  value,
  save,
  register,
}: {
  field: Feld;
  value: FieldValue | null;
  save: (value: FieldValue | null) => Promise<unknown>;
  /** Meldet das Feld bei der Liste an, damit sie es vor einem Seitenwechsel speichern kann */
  register: (handle: FieldHandle) => () => void;
}) {
  const { form, state, error, dirty, commit, edited, focus } = useAutosave(field, value, save);
  const id = `feld-${field.id}`;
  // Nach jedem Rendern neu, damit die Liste nie eine alte Fassung aufruft
  useEffect(() => register({ dirty, commit, focus }));
  return (
    <form
      ref={form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void commit();
      }}
      onInput={edited}
      onBlur={(e) => {
        // Verliert nur das Fenster den Fokus, bleibt das Feld das aktive Element: Es ist noch in Arbeit
        if (document.activeElement !== e.target) void commit();
      }}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="min-w-0 font-medium [overflow-wrap:anywhere]">
          {feldLabel(field)}
        </label>
        <span role="status" className="shrink-0 text-muted text-xs">
          {state === "saving" ? m.order_field_saving() : state === "saved" ? m.order_field_saved() : ""}
        </span>
      </div>
      <FieldInput id={id} feld={field} name="wert" wert={value} errorId={error ? `${id}-fehler` : undefined} />
      {error && (
        <p id={`${id}-fehler`} role="alert" className="m-0 text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * Die eigenen Felder eines Dokuments zum Bearbeiten. Jedes speichert sich beim Verlassen oder mit Enter; vor einem
 * Seitenwechsel wird Offenes gespeichert, und was sich nicht speichern lässt, geht nur nach einer Rückfrage verloren
 */
export function DocumentFields({
  documentId,
  fields,
  values,
}: {
  documentId: string;
  fields: Feld[];
  values: Map<string, FieldValue>;
}) {
  const queryClient = useQueryClient();
  const handles = useRef(new Map<string, FieldHandle>());
  const cancelled = useRef(false);
  const isDirty = (f: Feld) => !!handles.current.get(f.id)?.dirty();
  const blocker = useBlocker({
    shouldBlockFn: async () => {
      const done = await Promise.all([...handles.current.values()].map((h) => h.commit()));
      return done.includes(false);
    },
    enableBeforeUnload: () => fields.some(isDirty),
    withResolver: true,
  });
  const blocked = blocker.status === "blocked";
  // Nach „Abbrechen“ zurück ins Feld; der Effekt läuft nach dem des Dialogs, der den Fokus an den Auslöser gibt
  // biome-ignore lint/correctness/useExhaustiveDependencies: das Schließen der Rückfrage ist der Auslöser
  useEffect(() => {
    if (blocked || !cancelled.current) return;
    cancelled.current = false;
    const open = fields.find(isDirty);
    if (open) handles.current.get(open.id)?.focus();
  }, [blocked]);

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div>
        <h3 className="m-0 font-medium text-muted text-sm">{m.order_fields()}</h3>
        <p className="m-0 text-muted text-xs">{m.order_fields_autosave()}</p>
      </div>
      {fields.map((f) => (
        <AutosaveField
          key={f.id}
          field={f}
          value={values.get(f.id) ?? null}
          save={async (wert) => {
            await api.ordnen(documentId, { felder: [{ feldId: f.id, wert }] });
            void queryClient.invalidateQueries();
          }}
          register={(handle) => {
            handles.current.set(f.id, handle);
            return () => handles.current.delete(f.id);
          }}
        />
      ))}
      <ConfirmDialog
        open={blocked}
        titel={m.order_field_discard_title()}
        folge={m.order_field_discard_text({
          felder: blocked
            ? fields
                .filter(isDirty)
                .map((f) => f.name)
                .join(", ")
            : "",
        })}
        verb={m.order_field_discard()}
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => {
          cancelled.current = true;
          blocker.reset?.();
        }}
      />
    </div>
  );
}
