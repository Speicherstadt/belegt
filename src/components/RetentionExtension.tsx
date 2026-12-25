import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { canWrite } from "../../shared/roles.ts";
import { api, type Einordnung, type Verlaengerung } from "../lib/api.ts";
import { tag } from "../lib/format.ts";
import { accessKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { CollapsibleCard } from "./CollapsibleCard.tsx";

const heute = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

/** Ob eine Verlängerung am heutigen Tag (in Deutschland) einer Löschung im Weg steht; der Server prüft es selbst */
export function extensionActive(v: Verlaengerung | null | undefined): boolean {
  return !!v && (v.unbefristet || (v.bis !== null && v.bis >= heute()));
}

/** Stand für den Kopf der zugeklappten Karte */
const extensionShort = (v: Verlaengerung) =>
  v.bis ? m.retention_until({ datum: tag(v.bis) }) : m.extension_option_open();

const knopf = "h-9 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle";
const feld = "h-9 rounded-md border border-border bg-bg px-3 font-normal aria-invalid:border-danger";

type Ziel = "stand" | "einstieg" | "formular";

/**
 * Wohin der Fokus nach dem Wechsel zwischen Stand und Formular geht: Der fokussierte Knopf verschwindet dabei, der
 * Fokus fiele sonst auf <body> (WCAG 2.4.3). Gesetzt wird er nach dem Rendern, wenn das Ziel da ist.
 */
function useFokusNach() {
  const stand = useRef<HTMLParagraphElement>(null);
  const einstieg = useRef<HTMLButtonElement>(null);
  const gewaehlt = useRef<HTMLInputElement>(null);
  const [fokus, setFokus] = useState<{ ziel: Ziel; n: number } | null>(null);
  useEffect(() => {
    if (fokus) ({ stand, einstieg, formular: gewaehlt })[fokus.ziel].current?.focus();
  }, [fokus]);
  const fokusNach = (ziel: Ziel) => setFokus((f) => ({ ziel, n: (f?.n ?? 0) + 1 }));
  return { stand, einstieg, gewaehlt, fokusNach };
}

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
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const [offen, setOffen] = useState(false);
  const [art, setArt] = useState<"bis" | "unbefristet">(verlaengerung?.unbefristet ? "unbefristet" : "bis");
  const [zuFrueh, setZuFrueh] = useState(false);
  const datum = useRef<HTMLInputElement>(null);
  const { stand, einstieg, gewaehlt, fokusNach } = useFokusNach();
  const speichern = useMutation({
    mutationFn: (eingabe: Parameters<typeof api.verlaengern>[1]) => api.verlaengern(dokumentId, eingabe),
    onSuccess: async (neu) => {
      await queryClient.invalidateQueries();
      setArt(neu.unbefristet ? "unbefristet" : "bis");
      setOffen(false);
      fokusNach("stand");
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
    <CollapsibleCard title={m.extension_title()} hint={verlaengerung ? extensionShort(verlaengerung) : undefined}>
      <p ref={stand} tabIndex={-1} className={`m-0 text-sm ${verlaengerung ? "" : "text-muted"}`}>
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
              ref={einstieg}
              type="button"
              onClick={() => {
                speichern.reset();
                setZuFrueh(false);
                setOffen(true);
                fokusNach("formular");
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
          <ArtWahl
            art={art}
            gewaehlt={gewaehlt}
            onChange={(a) => {
              setArt(a);
              setZuFrueh(false);
            }}
          />
          {art === "bis" && (
            <TagFeld
              datum={datum}
              fristBis={fristBis}
              bis={verlaengerung?.bis ?? null}
              zuFrueh={zuFrueh}
              onChange={() => setZuFrueh(false)}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setOffen(false);
                fokusNach("einstieg");
              }}
              className={knopf}
            >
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
    </CollapsibleCard>
  );
}

/** Mindestens bis zu einem Tag oder bis auf Weiteres; gewaehlt zeigt auf das gewählte Feld (Fokus beim Öffnen) */
function ArtWahl({
  art,
  gewaehlt,
  onChange,
}: {
  art: "bis" | "unbefristet";
  gewaehlt: RefObject<HTMLInputElement | null>;
  onChange: (art: "bis" | "unbefristet") => void;
}) {
  const optionen = [
    ["bis", m.extension_option_until()],
    ["unbefristet", m.extension_option_open()],
  ] as const;
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0 text-sm">
      <legend className="mb-2 p-0 font-medium">{m.extension_how()}</legend>
      {optionen.map(([wert, text]) => (
        <label key={wert} className="flex items-center gap-2">
          <input
            ref={art === wert ? gewaehlt : undefined}
            type="radio"
            name="art"
            checked={art === wert}
            onChange={() => onChange(wert)}
          />
          {text}
        </label>
      ))}
    </fieldset>
  );
}

/** Der Tag, bis zu dem mindestens aufbewahrt wird; die Meldung am Feld, wenn er nicht nach dem Fristende liegt */
function TagFeld({
  datum,
  fristBis,
  bis,
  zuFrueh,
  onChange,
}: {
  datum: RefObject<HTMLInputElement | null>;
  fristBis: string;
  bis: string | null;
  zuFrueh: boolean;
  onChange: () => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <label htmlFor={`${id}-bis`} className="font-medium">
        {m.extension_date()}
      </label>
      <input
        ref={datum}
        id={`${id}-bis`}
        name="bis"
        type="date"
        defaultValue={bis ?? ""}
        aria-invalid={zuFrueh || undefined}
        aria-describedby={`${id}-${zuFrueh ? "fehler" : "hilfe"}`}
        onChange={onChange}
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
  );
}
