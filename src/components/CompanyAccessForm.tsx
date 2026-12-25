import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { ApiFehler, CompanyAccessInput, CompanyProvider } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { COMPANY_TEXTS, type Problem } from "./company-providers.ts";
import { Feld, feldKlasse, Knopfzeile, knopf, satz, ueberschrift } from "./MailboxAnlegenTeile.tsx";
import { Meldung } from "./Meldung.tsx";

/** Je Grund der Prüfung (422), der Eingabe (400), einer anderen Firma (409) oder eines sonstigen Fehlers */
function problemOf(f: ApiFehler, anbieter: CompanyProvider, mandant: string): Problem {
  const texte = COMPANY_TEXTS[anbieter];
  if (f.status === 400)
    return {
      titel: m.company_mail_err_input_title(),
      tun: m.company_mail_err_input_do(),
      feld: f.feld ?? null,
      knopf: m.mailboxes_err_eingabe_action(),
    };
  if (f.status === 409) return texte.andereFirma(mandant);
  const probleme: Record<string, Problem> = texte.probleme();
  return (
    probleme[f.grund ?? ""] ?? {
      titel: m.company_mail_err_other_title(),
      tun: m.company_mail_err_other_do(),
      feld: null,
      knopf: m.offline_retry(),
    }
  );
}

/** Wert eines Felds; bei einer Datei ihr Inhalt, leer, wenn sie sich nicht mehr lesen lässt (der Server lehnt das ab) */
const fieldValue = async (f: FormData, name: string): Promise<string> => {
  const wert = f.get(name);
  return wert instanceof File ? wert.text().catch(() => "") : String(wert ?? "").trim();
};

/**
 * Zugang hinterlegen oder erneuern; ersetzt den Inhalt der Karte (DESIGN.md „Anlegen in einer Karte“). Der Server
 * prüft beim Absenden und speichert nur bei Erfolg; alle Eingaben bleiben bei einem Fehler stehen.
 */
export function CompanyAccessForm({
  anbieter,
  vorhanden,
  laeuft,
  fehler,
  onAbsenden,
  onAbbrechen,
}: {
  anbieter: CompanyProvider;
  /** Beim Ändern: der bisherige Zugang; das Geheimnis ist immer neu einzugeben */
  vorhanden: { mandant: string; clientId: string } | null;
  laeuft: boolean;
  fehler: ApiFehler | null;
  onAbsenden: (e: CompanyAccessInput) => void;
  onAbbrechen: () => void;
}) {
  const texte = COMPANY_TEXTS[anbieter];
  const felder = texte.felder(vorhanden);
  const prefix = useId();
  const meldungId = `${prefix}-meldung`;
  const titel = useRef<HTMLHeadingElement>(null);
  const meldung = useRef<HTMLDivElement>(null);
  const formular = useRef<HTMLFormElement>(null);
  const [bereinigt, setBereinigt] = useState<ApiFehler | null>(null);
  const problem = fehler && problemOf(fehler, anbieter, vorhanden?.mandant ?? "");
  const ungueltig = fehler && fehler !== bereinigt ? problem!.feld : null;
  const feld = { prefix, ungueltig, meldungId, geaendert: () => setBereinigt(fehler) };
  useEffect(() => titel.current?.focus(), []);
  useEffect(() => {
    if (fehler) meldung.current?.focus();
  }, [fehler]);

  async function absenden(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (laeuft) return;
    const f = new FormData(e.currentTarget);
    const werte = await Promise.all(felder.map(async ({ name }) => [name, await fieldValue(f, name)] as const));
    onAbsenden(Object.fromEntries(werte));
  }
  function beheben() {
    const el = problem?.feld ? formular.current?.elements.namedItem(problem.feld) : null;
    if (el instanceof HTMLInputElement) el.focus();
    else formular.current?.requestSubmit();
  }

  return (
    <div className="flex flex-col gap-4">
      <h3 ref={titel} tabIndex={-1} className={ueberschrift}>
        {vorhanden ? m.company_mail_change() : m.company_mail_setup()}
      </h3>
      <p className={satz}>
        {texte.einleitung()}{" "}
        <a href={texte.doku} target="_blank" rel="noreferrer" className="inline-flex min-h-6 items-center underline">
          {texte.dokuText()}
        </a>
      </p>
      <form ref={formular} onSubmit={absenden} className="grid max-w-xl gap-4 md:grid-cols-2">
        {fehler && problem && (
          <Meldung
            eingebettet
            titelId={meldungId}
            huelle={meldung}
            was={problem.titel}
            verloren={m.company_mail_err_kept()}
            details={[fehler.message, fehler.details].filter(Boolean).join("\n")}
          >
            <p className="m-0">{problem.tun}</p>
            <button type="button" onClick={beheben} className={`${knopf} bg-bg`}>
              {problem.knopf}
            </button>
          </Meldung>
        )}
        <fieldset disabled={laeuft} className="m-0 grid min-w-0 gap-4 border-0 p-0 md:col-span-2 md:grid-cols-2">
          {felder.map((f) => (
            <Feld key={f.name} {...feld} name={f.name} label={f.label} hilfe={f.hilfe}>
              {(p) => (
                <input
                  {...p}
                  type={f.type ?? "text"}
                  required
                  {...(f.type === "file" ? { accept: ".json,application/json" } : { maxLength: 1000 })}
                  autoComplete={f.type === "password" ? "new-password" : "off"}
                  defaultValue={f.wert}
                  className={f.type === "file" ? `${feldKlasse} h-auto! py-1.5` : feldKlasse}
                />
              )}
            </Feld>
          ))}
        </fieldset>
        <Knopfzeile
          laeuft={laeuft}
          statusId={`${prefix}-status`}
          onAbbrechen={onAbbrechen}
          pruefung={m.company_mail_checking()}
          absenden={m.company_mail_submit()}
        />
      </form>
    </div>
  );
}
