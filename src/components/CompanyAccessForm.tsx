import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { ApiFehler, CompanyAccessInput } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { Feld, feldKlasse, Knopfzeile, knopf, satz, ueberschrift } from "./MailboxAnlegenTeile.tsx";
import { Meldung } from "./Meldung.tsx";

const COMPANY_MAIL_DOCS = "https://belegt.store/eingang.html#firmenpostfaecher";

type Problem = { titel: string; tun: string; feld: string | null; knopf: string };

/** Je Grund der Prüfung (422), der Eingabe (400), eines anderen Mandanten (409) oder eines sonstigen Fehlers: was ist, was hilft, welches Feld */
function problemOf(f: ApiFehler, mandant: string): Problem {
  const andere = {
    titel: m.company_mail_err_other_title(),
    tun: m.company_mail_err_other_do(),
    feld: null,
    knopf: m.offline_retry(),
  };
  if (f.status === 400)
    return {
      titel: m.company_mail_err_input_title(),
      tun: m.company_mail_err_input_do(),
      feld: f.feld ?? null,
      knopf: m.mailboxes_err_eingabe_action(),
    };
  if (f.status === 409)
    return {
      titel: m.company_mail_err_tenant_title(),
      tun: m.company_mail_err_tenant_do({ mandant }),
      feld: "mandant",
      knopf: m.company_mail_err_tenant_action(),
    };
  const faelle: Record<string, Problem> = {
    app: {
      titel: m.company_mail_err_app_title(),
      tun: m.company_mail_err_app_do(),
      feld: "geheimnis",
      knopf: m.company_mail_err_app_action(),
    },
    verzeichnis: { ...andere, titel: m.company_mail_err_verzeichnis_title(), tun: m.company_mail_err_verzeichnis_do() },
    postfach: {
      titel: m.company_mail_err_postfach_title(),
      tun: m.company_mail_err_postfach_do(),
      feld: "postfach",
      knopf: m.company_mail_err_postfach_action(),
    },
  };
  return faelle[f.grund ?? ""] ?? andere;
}

/**
 * Zugang der App hinterlegen oder erneuern; ersetzt den Inhalt der Karte (DESIGN.md „Anlegen in einer Karte“). Der Server
 * prüft beim Absenden und speichert nur bei Erfolg; alle Eingaben bleiben bei einem Fehler stehen.
 */
export function CompanyAccessForm({
  vorhanden,
  laeuft,
  fehler,
  onAbsenden,
  onAbbrechen,
}: {
  /** Beim Ändern: der bisherige Zugang; das Geheimnis ist immer neu einzugeben */
  vorhanden: { mandant: string; clientId: string } | null;
  laeuft: boolean;
  fehler: ApiFehler | null;
  onAbsenden: (e: CompanyAccessInput) => void;
  onAbbrechen: () => void;
}) {
  const prefix = useId();
  const meldungId = `${prefix}-meldung`;
  const titel = useRef<HTMLHeadingElement>(null);
  const meldung = useRef<HTMLDivElement>(null);
  const formular = useRef<HTMLFormElement>(null);
  const [bereinigt, setBereinigt] = useState<ApiFehler | null>(null);
  const problem = fehler && problemOf(fehler, vorhanden?.mandant ?? "");
  const ungueltig = fehler && fehler !== bereinigt ? problem!.feld : null;
  const feld = { prefix, ungueltig, meldungId, geaendert: () => setBereinigt(fehler) };
  useEffect(() => titel.current?.focus(), []);
  useEffect(() => {
    if (fehler) meldung.current?.focus();
  }, [fehler]);

  function absenden(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const wert = (name: string) => String(f.get(name)).trim();
    if (!laeuft)
      onAbsenden({
        mandant: wert("mandant"),
        clientId: wert("clientId"),
        geheimnis: wert("geheimnis"),
        postfach: wert("postfach"),
      });
  }
  function beheben() {
    const el = problem?.feld ? formular.current?.elements.namedItem(problem.feld) : null;
    if (el instanceof HTMLInputElement) el.focus();
    else formular.current?.requestSubmit();
  }

  const felder = [
    { name: "mandant", label: m.company_mail_tenant(), hilfe: m.company_mail_tenant_help(), wert: vorhanden?.mandant },
    {
      name: "clientId",
      label: m.company_mail_client(),
      hilfe: m.company_mail_client_help(),
      wert: vorhanden?.clientId,
    },
    { name: "geheimnis", label: m.company_mail_secret(), hilfe: m.company_mail_secret_help(), type: "password" },
    { name: "postfach", label: m.company_mail_probe(), hilfe: m.company_mail_probe_help(), type: "email" },
  ];
  return (
    <div className="flex flex-col gap-4">
      <h3 ref={titel} tabIndex={-1} className={ueberschrift}>
        {vorhanden ? m.company_mail_change() : m.company_mail_setup()}
      </h3>
      <p className={satz}>
        {m.company_mail_lede()}{" "}
        <a
          href={COMPANY_MAIL_DOCS}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-6 items-center underline"
        >
          {m.company_mail_docs()}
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
                  maxLength={1000}
                  autoComplete={f.type === "password" ? "new-password" : "off"}
                  defaultValue={f.wert}
                  className={feldKlasse}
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
