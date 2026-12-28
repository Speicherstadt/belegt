import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type ApiFehler,
  api,
  type CompanyAccessInput,
  type CompanyMailboxList,
  type CompanyProvider,
} from "../lib/api.ts";
import { zeitpunkt } from "../lib/format.ts";
import { mailboxKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { verwaltungsKarte } from "./Ausklappbar.tsx";
import { CompanyAccessForm } from "./CompanyAccessForm.tsx";
import { CompanyMailboxNotice, CompanyMailboxPicker } from "./CompanyMailboxPicker.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { COMPANY_TEXTS } from "./company-providers.ts";
import { knopf } from "./MailboxAnlegenTeile.tsx";

/** Stand des Abgleichs mit „Jetzt abgleichen“, Ändern und Entfernen des Zugangs */
function AccessState({
  zugang,
  melden,
  aendern,
}: {
  zugang: NonNullable<CompanyMailboxList["zugang"]>;
  melden: (text: string | null) => void;
  aendern: () => void;
}) {
  const queryClient = useQueryClient();
  const { anbieter } = zugang;
  const texte = COMPANY_TEXTS[anbieter];
  const [fragen, setFragen] = useState(false);
  const abgleichen = useMutation({
    mutationFn: () => api.syncCompanyMailboxes(anbieter),
    onMutate: () => melden(null),
    onSuccess: () => melden(m.company_mail_synced()),
    onSettled: () => queryClient.invalidateQueries({ queryKey: mailboxKeys.company(anbieter) }),
  });
  const entfernen = useMutation({
    mutationFn: () => api.removeCompanyAccess(anbieter),
    onSuccess: async () => {
      setFragen(false);
      melden(m.company_mail_removed());
      await queryClient.invalidateQueries({ queryKey: mailboxKeys.company(anbieter) });
    },
  });
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="m-0 text-muted [overflow-wrap:anywhere]">
        {texte.stand({ mandant: zugang.mandant, wann: zeitpunkt(zugang.abgeglichenAm) })}
      </p>
      {abgleichen.error ? (
        <p role="alert" className="m-0 text-danger">
          {m.company_mail_sync_failed({ meldung: abgleichen.error.message })}
        </p>
      ) : (
        zugang.letzterFehler && (
          <p className="m-0 text-danger">{m.company_mail_sync_error({ meldung: zugang.letzterFehler })}</p>
        )
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button
          type="button"
          aria-busy={abgleichen.isPending}
          onClick={() => !abgleichen.isPending && abgleichen.mutate()}
          className={knopf}
        >
          {abgleichen.isPending ? m.company_mail_syncing() : m.company_mail_sync()}
        </button>
        <button type="button" onClick={aendern} className={knopf}>
          {m.company_mail_change()}
        </button>
        <button
          type="button"
          onClick={() => {
            entfernen.reset();
            setFragen(true);
          }}
          className={knopf}
        >
          {m.company_mail_remove()}
        </button>
      </div>
      <ConfirmDialog
        open={fragen}
        titel={m.company_mail_remove_title()}
        folge={texte.entfernen()}
        verb={m.company_mail_remove()}
        pending={entfernen.isPending}
        fehler={entfernen.error?.message}
        onConfirm={() => entfernen.mutate()}
        onCancel={() => setFragen(false)}
      />
    </div>
  );
}

/**
 * Alle Postfächer einer Firma aus Microsoft 365 oder Google Workspace (docs/firmenpostfaecher.md), je Anbieter eine Karte, nur für
 * den Inhaber: Zugang hinterlegen, dann Postfächer auswählen. Angebundene stehen danach in der Karte „Postfächer“ wie jedes andere.
 */
export function CompanyMailboxes({ anbieter }: { anbieter: CompanyProvider }) {
  const id = `firmenpostfaecher-${anbieter}`;
  const { name, hinweis } = COMPANY_TEXTS[anbieter];
  const queryClient = useQueryClient();
  const zeile = useRef<HTMLParagraphElement>(null);
  const titel = useRef<HTMLHeadingElement>(null);
  const [formular, setFormular] = useState(false);
  const [rueckmeldung, setRueckmeldung] = useState<string | null>(null);
  const liste = useQuery({ queryKey: mailboxKeys.company(anbieter), queryFn: () => api.companyMailboxes(anbieter) });
  const speichern = useMutation({
    mutationFn: (e: CompanyAccessInput) => api.saveCompanyAccess(anbieter, e),
    onSuccess: (neu) => {
      queryClient.setQueryData(mailboxKeys.company(anbieter), neu);
      setRueckmeldung(m.company_mail_saved());
      setFormular(false);
    },
  });
  const zugang = liste.data?.zugang ?? null;
  useEffect(() => {
    if (rueckmeldung) zeile.current?.focus();
  }, [rueckmeldung]);
  const oeffnen = () => {
    speichern.reset();
    setRueckmeldung(null);
    setFormular(true);
  };

  return (
    <section aria-labelledby={id} className={verwaltungsKarte}>
      <h2 id={id} ref={titel} tabIndex={-1} className="m-0 font-semibold text-base">
        {m.company_mail_title({ anbieter: name })}
      </h2>
      {hinweis && <p className="m-0 text-sm">{hinweis()}</p>}
      {formular ? (
        <CompanyAccessForm
          anbieter={anbieter}
          vorhanden={zugang}
          laeuft={speichern.isPending}
          fehler={speichern.error as ApiFehler | null}
          onAbsenden={(e) => speichern.mutate(e)}
          onAbbrechen={() => {
            setFormular(false);
            titel.current?.focus();
          }}
        />
      ) : (
        <>
          <p className="m-0 text-muted text-sm">{m.company_mail_intro()}</p>
          {rueckmeldung && (
            <p ref={zeile} role="status" tabIndex={-1} className="m-0 text-sm">
              {rueckmeldung}
            </p>
          )}
          {liste.error && (
            <p role="alert" className="m-0 text-danger text-sm">
              {liste.error.message}
            </p>
          )}
          {zugang && liste.data && (
            <>
              <CompanyMailboxNotice
                anbieter={anbieter}
                postfaecher={liste.data.postfaecher}
                bestaetigt={() => setRueckmeldung(m.company_mail_seen_done())}
              />
              <CompanyMailboxPicker anbieter={anbieter} postfaecher={liste.data.postfaecher} />
              <AccessState zugang={zugang} melden={setRueckmeldung} aendern={oeffnen} />
            </>
          )}
          {liste.data && !zugang && (
            <button type="button" onClick={oeffnen} className={`${knopf} self-start`}>
              {m.company_mail_setup()}
            </button>
          )}
        </>
      )}
    </section>
  );
}
