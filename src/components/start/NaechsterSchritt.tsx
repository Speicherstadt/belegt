import { Link } from "@tanstack/react-router";
import { ChevronRight, CircleCheck } from "lucide-react";
import type { ReactNode } from "react";
import { darfBearbeiten, darfSchreiben } from "../../../shared/rollen.ts";
import type { Ich, Start } from "../../lib/api.ts";
import { m } from "../../paraglide/messages.js";

/** Einrichten der App aufs Handy: die Doku, denn die App liefert sie nicht selbst aus (wie BACKUP_DOKU und GLOSSARY) */
// i18n-ignore: eine Adresse, kein Text; der Anker ist die Überschrift „Unterwegs mit dem Handy“ in docs/eingang.md
export const APP_DOKU = "https://belegt.store/eingang.html#unterwegs-mit-dem-handy";

export type Schritt = "hochladen" | "einordnen" | "erledigt";

/**
 * Die eine Aufgabe der Startseite, in fester Reihenfolge: leeres Archiv, dann Eingang nicht leer, sonst erledigt.
 * Wer nicht hochladen und einordnen darf, bekommt keine (null); `gesamt` enthält `eingang`, ein leeres Archiv hat
 * also nie etwas im Eingang. Beim Mitarbeiter zählt der Server schon im Sichtbereich.
 */
export function naechsterSchritt(start: Pick<Start, "gesamt" | "eingang">, ich: Ich): Schritt | null {
  if (!darfBearbeiten(ich)) return null;
  if (start.gesamt === 0) return "hochladen";
  return start.eingang > 0 ? "einordnen" : "erledigt";
}

const hauptknopf =
  "inline-flex h-(--control-h) w-full items-center justify-center rounded-md bg-primary px-4 font-medium text-onprimary text-sm pointer-coarse:text-base hover:bg-primary/90 motion-safe:transition-transform motion-safe:duration-100 motion-safe:active:scale-97 sm:w-auto sm:self-start";

function texte(schritt: Schritt, eingang: number) {
  if (schritt === "hochladen")
    return { titel: m.start_next_first_title(), text: m.start_next_first_text(), knopf: m.archive_empty_upload() };
  if (schritt === "einordnen")
    return {
      titel: m.start_next_classify_title({ anzahl: String(eingang) }),
      text: m.start_next_classify_text(),
      knopf: m.start_next_classify_button(),
    };
  return { titel: m.start_next_done_title(), text: m.start_next_done_text(), knopf: null };
}

/**
 * Karte „Nächster Schritt“ (DESIGN.md, Startseite): eine Aufgabe, höchstens ein Knopf. Beide Aufgaben führen zum
 * Eingang; der Dateidialog lässt sich von außen nicht öffnen. Im leeren Archiv klappen darunter die anderen Wege auf
 */
export function NaechsterSchritt({ start, ich }: { start: Start; ich: Ich }) {
  const schritt = naechsterSchritt(start, ich);
  if (!schritt) return null;
  const erledigt = schritt === "erledigt";
  const { titel, text, knopf } = texte(schritt, start.eingang);
  return (
    <div className="flex flex-col gap-2">
      <section
        aria-labelledby="start-next-label start-next-title"
        className={`flex flex-col gap-4 rounded-lg border p-4 ${erledigt ? "border-border" : "border-fg sm:p-6"}`}
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <p id="start-next-label" className="m-0 font-medium text-muted text-sm">
              {m.start_next_label()}
            </p>
            <div className="flex items-center gap-2">
              {erledigt && <CircleCheck aria-hidden="true" className="size-5 shrink-0" />}
              <h2 id="start-next-title" className="m-0 font-semibold text-lg/6 [overflow-wrap:anywhere]">
                {titel}
              </h2>
            </div>
          </div>
          <p className="m-0 max-w-prose text-muted text-sm [overflow-wrap:anywhere]">{text}</p>
        </div>
        {knopf && (
          <Link to="/eingang" className={hauptknopf}>
            {knopf}
          </Link>
        )}
      </section>
      {schritt === "hochladen" && darfSchreiben(ich.role) && <AndereWege />}
    </div>
  );
}

const zeile = "inline-flex min-h-(--control-h) items-center font-medium text-sm underline underline-offset-2";

/** Postfach, Umzug und App: Einrichtung, nur im leeren Archiv und nur für den Inhaber; immer zu, ohne Kasten */
function AndereWege() {
  return (
    <details className="group">
      <summary className="flex min-h-(--control-h) cursor-pointer list-none items-center gap-2 rounded-md font-medium text-sm hover:underline hover:underline-offset-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />
        {m.start_other_ways()}
      </summary>
      <ul className="m-0 ml-6 flex list-none flex-col p-0">
        <Weg text={m.first_mailbox_text()}>
          <Link to="/quellen" className={zeile}>
            {m.first_mailbox()}
          </Link>
        </Weg>
        <Weg text={m.first_paperless_text()}>
          <Link to="/quellen" search={{ bereich: "umzug" }} className={zeile}>
            {m.first_paperless()}
          </Link>
        </Weg>
        <Weg text={m.first_app_text()}>
          <a href={APP_DOKU} target="_blank" rel="noreferrer" className={zeile}>
            {m.first_app()}
          </a>
        </Weg>
      </ul>
    </details>
  );
}

function Weg({ text, children }: { text: string; children: ReactNode }) {
  return (
    <li className="flex flex-col border-border border-t py-2 first:mt-2">
      {children}
      <span className="text-muted text-sm [overflow-wrap:anywhere]">{text}</span>
    </li>
  );
}
