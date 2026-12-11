import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { canWrite } from "../../shared/roles.ts";
import { api, type Einordnung, type Verlaengerung } from "../lib/api.ts";
import { tag } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";

const heute = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

/** Ob eine Verlängerung am heutigen Tag (in Deutschland) einer Löschung im Weg steht; der Server prüft es selbst */
export function extensionActive(v: Verlaengerung | null | undefined): boolean {
  return !!v && (v.unbefristet || (v.bis !== null && v.bis >= heute()));
}

const knopf = "h-9 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle";
const feld = "h-9 rounded-md border border-border bg-bg px-3 font-normal aria-invalid:border-danger";

/**
 * Verlängerte Aufbewahrung auf der Dokumentseite: Stand und, für den Inhaber, das Formular auf Klick. Sie verlängert
 * nur; die Frist der Einordnung bleibt (docs/fristen.md).
 */
export function RetentionExtension({
  dokumentId,
  einordnung,
  verlaengerung,
}: {
  dokumentId: string;
  einordnung: Einordnung | null;
  verlaengerung: Verlaengerung | null;
}) {
  const queryClient = useQueryClient();
  const ich = useQuery({ queryKey: ["ich"], queryFn: api.ich });
  const [offen, setOffen] = useState(false);
  const [art, setArt] = useState<"bis" | "unbefristet">(verlaengerung?.unbefristet ? "unbefristet" : "bis");
  const [zuFrueh, setZuFrueh] = useState(false);
  const datum = useRef<HTMLInputElement>(null);
  const id = useId();
  const speichern = useMutation({
    mutationFn: (eingabe: Parameters<typeof api.verlaengern>[1]) => api.verlaengern(dokumentId, eingabe),
    onSuccess: async () => {
      setOffen(false);
      await queryClient.invalidateQueries();
    },
  });
  const fristBis = einordnung?.fristBis ?? null;
  const schreiben = canWrite(ich.data?.role);
  // Ohne Frist gibt es nichts zu verlängern; eine frühere Verlängerung bleibt sichtbar und lässt sich entfernen
  if (!verlaengerung && (!fristBis || !schreiben)) return null;

  function absenden(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (art === "unbefristet") return speichern.mutate({ art });
    const bis = String(new FormData(e.currentTarget).get("bis") ?? "");
    if (!bis || (fristBis && bis <= fristBis)) {
      setZuFrueh(true);
      datum.current?.focus();
      return;
    }
    speichern.mutate({ art, bis });
  }

  return (
    <section aria-labelledby={`${id}-titel`} className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h2 id={`${id}-titel`} className="m-0 font-semibold text-base">
        {m.extension_title()}
      </h2>
      <p className={`m-0 text-sm ${verlaengerung ? "" : "text-muted"}`}>
        {verlaengerung?.unbefristet
          ? m.extension_open()
          : verlaengerung?.bis
            ? m.extension_until({ datum: tag(verlaengerung.bis) })
            : m.extension_none({ datum: tag(fristBis!) })}
      </p>
      {schreiben && !offen && (
        <div className="flex flex-wrap gap-2">
          {verlaengerung && (
            <button type="button" onClick={() => speichern.mutate({ art: "keine" })} className={knopf}>
              {m.extension_remove()}
            </button>
          )}
          {fristBis && (
            <button
              type="button"
              onClick={() => {
                speichern.reset();
                setZuFrueh(false);
                setOffen(true);
              }}
              className={knopf}
            >
              {verlaengerung ? m.extension_change() : m.extension_add()}
            </button>
          )}
        </div>
      )}
      {schreiben && offen && fristBis && (
        <form onSubmit={absenden} noValidate className="flex flex-col gap-3">
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0 text-sm">
            <legend className="mb-2 p-0 font-medium">{m.extension_how()}</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="art" checked={art === "bis"} onChange={() => setArt("bis")} />
              {m.extension_option_until()}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="art"
                checked={art === "unbefristet"}
                onChange={() => {
                  setArt("unbefristet");
                  setZuFrueh(false);
                }}
              />
              {m.extension_option_open()}
            </label>
          </fieldset>
          {art === "bis" && (
            <div className="flex flex-col gap-1.5 text-sm">
              <label htmlFor={`${id}-bis`} className="font-medium">
                {m.extension_date()}
              </label>
              <input
                ref={datum}
                id={`${id}-bis`}
                name="bis"
                type="date"
                defaultValue={verlaengerung?.bis ?? ""}
                aria-invalid={zuFrueh || undefined}
                aria-describedby={`${id}-${zuFrueh ? "fehler" : "hilfe"}`}
                onChange={() => setZuFrueh(false)}
                className={`${feld} self-start`}
              />
              {zuFrueh ? (
                <p id={`${id}-fehler`} role="alert" className="m-0 text-danger">
                  {m.extension_date_error({ datum: tag(fristBis) })}
                </p>
              ) : (
                <p id={`${id}-hilfe`} className="m-0 text-muted">
                  {m.extension_date_hint({ datum: tag(fristBis) })}
                </p>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setOffen(false)} className={knopf}>
              {m.form_cancel()}
            </button>
            <button
              type="submit"
              aria-busy={speichern.isPending || undefined}
              className="h-9 rounded-md bg-primary px-4 font-medium text-onprimary text-sm"
            >
              {m.extension_save()}
            </button>
          </div>
        </form>
      )}
      {speichern.error && (
        <p role="alert" className="m-0 text-danger text-sm">
          {m.extension_failed({ meldung: speichern.error.message })}
        </p>
      )}
    </section>
  );
}
