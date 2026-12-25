import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId } from "react";
import { MAX_DAYS } from "../../shared/access-log.ts";
import type { AccessLogSettings as Settings } from "../../shared/api/access-log.ts";
import { api } from "../lib/api.ts";
import { accessKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { AccessEntries } from "./AccessEntries.tsx";
import { verwaltungsKarte } from "./Ausklappbar.tsx";

const knopf =
  "inline-flex h-(--control-h) items-center rounded-md border border-border px-4 font-medium text-sm hover:bg-subtle disabled:opacity-60";

/** Zugriffsprotokoll ein- und ausschalten und die Frist wählen; auf der Seite Zugänge, nur für den Inhaber */
export function AccessLogSettings() {
  const queryClient = useQueryClient();
  const id = useId();
  const settings = useQuery({ queryKey: accessKeys.accessLog, queryFn: api.accessLogSettings });
  const save = useMutation({
    mutationFn: api.saveAccessLogSettings,
    onSuccess: async (saved) => {
      queryClient.setQueryData(accessKeys.accessLog, saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accessKeys.me }),
        queryClient.invalidateQueries({ queryKey: accessKeys.log }),
      ]);
    },
  });
  if (!settings.data) return null;
  const { an, tage } = settings.data;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.mutate({ an: true, tage: Number(new FormData(e.currentTarget).get("tage")) } satisfies Settings);
  }

  return (
    <section aria-labelledby={`${id}-titel`} className={verwaltungsKarte}>
      <h2 id={`${id}-titel`} className="m-0 font-semibold text-base">
        {m.access_log_title()}
      </h2>
      <p className="m-0 text-muted text-sm">{m.access_log_intro()}</p>
      <p role="status" className="m-0 font-medium text-sm">
        {an ? m.access_log_on({ tage: String(tage) }) : m.access_log_off()}
      </p>
      {!an && (
        <div className="flex flex-col gap-2 rounded-lg bg-subtle p-4 text-sm">
          <p className="m-0 font-medium">{m.access_log_before()}</p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
            <li>{m.access_log_before_basis()}</li>
            <li>{m.access_log_before_council()}</li>
            <li>{m.access_log_before_days()}</li>
          </ul>
          <p className="m-0 text-muted">{m.access_log_no_advice()}</p>
        </div>
      )}
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-tage`} className="font-medium text-sm">
            {m.access_log_days()}
          </label>
          <input
            key={tage}
            id={`${id}-tage`}
            name="tage"
            type="number"
            inputMode="numeric"
            required
            min={1}
            max={MAX_DAYS}
            step={1}
            defaultValue={tage}
            aria-describedby={`${id}-hilfe`}
            className="h-(--control-h) w-32 rounded-md border border-border bg-bg px-3 text-base sm:text-sm"
          />
          <p id={`${id}-hilfe`} className="m-0 text-muted text-sm">
            {m.access_log_days_hint()}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={save.isPending}
            className="h-(--control-h) rounded-md bg-primary px-4 font-medium text-onprimary text-sm disabled:opacity-60"
          >
            {an ? m.access_log_save() : m.access_log_switch_on()}
          </button>
          {an && (
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => save.mutate({ an: false, tage })}
              className={knopf}
            >
              {m.access_log_switch_off()}
            </button>
          )}
          <Link to="/zugriffe" className={knopf}>
            {m.access_log_show()}
          </Link>
        </div>
        {save.error && (
          <p role="alert" className="m-0 text-danger text-sm">
            {save.error.message}
          </p>
        )}
      </form>
    </section>
  );
}

/** Die letzten Zugriffe auf ein Dokument, im Reiter „Verlauf“; nur für den Inhaber und nur, wenn protokolliert wird */
export function DocumentAccesses({ dokumentId }: { dokumentId: string }) {
  const id = useId();
  const settings = useQuery({ queryKey: accessKeys.accessLog, queryFn: api.accessLogSettings });
  const query = { dokument: dokumentId };
  const log = useQuery({ queryKey: accessKeys.accessList(query), queryFn: () => api.accesses(query) });
  if (!settings.data || !log.data || (!settings.data.an && !log.data.gesamt)) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 rounded-lg border border-border p-4">
      <h2 id={id} className="m-0 font-semibold text-base">
        {m.accesses_title()}
      </h2>
      <p className="m-0 text-muted text-sm">
        {settings.data.an ? m.access_log_on({ tage: String(settings.data.tage) }) : m.access_log_off()}
      </p>
      {log.data.gesamt ? (
        <AccessEntries entries={log.data.eintraege.slice(0, 10)} />
      ) : (
        <p className="m-0 text-sm">{m.accesses_none()}</p>
      )}
      {log.data.gesamt > 10 && (
        <Link to="/zugriffe" search={{ dokument: dokumentId }} className="text-sm underline underline-offset-2">
          {m.accesses_all({ anzahl: String(log.data.gesamt) })}
        </Link>
      )}
    </section>
  );
}

/** Für alle außer dem Inhaber, auf jeder Seite und damit vor dem ersten Dokument */
export function AccessLogNotice({ days }: { days: number }) {
  return (
    <p className="m-0 border-border border-b bg-subtle px-4 py-2 text-sm sm:px-8 print:hidden">
      {m.access_log_notice({ tage: String(days) })}
    </p>
  );
}
