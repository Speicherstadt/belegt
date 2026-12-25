import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { AccessEntries } from "../components/AccessEntries.tsx";
import { EmptyState, PageHeader } from "../components/PageHeader.tsx";
import { Pagination } from "../components/Pagination.tsx";
import { api } from "../lib/api.ts";
import type { AccessQuery } from "../lib/api-zugriffe.ts";
import { accessKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

const feld = "h-(--control-h) max-w-full rounded-md border border-border bg-bg px-3 font-normal text-base sm:text-sm";

/** Das Zugriffsprotokoll mit Filter nach Person und Zeitraum; nur für den Inhaber. Der Filter steht in der Adresse */
export function AccessLogPage() {
  const { dokument, wer, von, bis, seite } = useSearch({ strict: false }) as AccessQuery;
  const query: AccessQuery = { dokument, wer, von, bis, seite };
  const navigate = useNavigate();
  const settings = useQuery({ queryKey: accessKeys.accessLog, queryFn: api.accessLogSettings });
  const log = useQuery({
    queryKey: accessKeys.accessList(query),
    queryFn: () => api.accesses(query),
    placeholderData: keepPreviousData,
  });
  const change = (next: AccessQuery) =>
    void navigate({ to: "/zugriffe", search: { ...query, seite: undefined, ...next }, replace: true });
  const filtered = !!(dokument || wer || von || bis);
  const page = Number(seite) || 1;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={m.accesses_title()} intro={m.accesses_intro()} />
      <p className="m-0 text-sm">
        {settings.data &&
          (settings.data.an ? m.access_log_on({ tage: String(settings.data.tage) }) : m.access_log_off())}{" "}
        <Link to="/zugaenge" className="underline underline-offset-2">
          {m.accesses_settings()}
        </Link>
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 max-w-full flex-col gap-2 font-medium text-sm">
          {m.accesses_filter_who()}
          <select value={wer ?? ""} onChange={(e) => change({ wer: e.target.value })} className={feld}>
            <option value="">{m.accesses_filter_all()}</option>
            {log.data?.wer.map((w) => (
              <option key={w.id} value={w.id}>
                {w.art === "token"
                  ? m.accesses_token({ name: w.name })
                  : w.art === "workflow"
                    ? m.accesses_workflow({ name: w.name })
                    : w.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-2 font-medium text-sm">
          {m.export_from()}
          <input type="date" value={von ?? ""} onChange={(e) => change({ von: e.target.value })} className={feld} />
        </label>
        <label className="flex flex-col gap-2 font-medium text-sm">
          {m.export_to()}
          <input type="date" value={bis ?? ""} onChange={(e) => change({ bis: e.target.value })} className={feld} />
        </label>
        {filtered && (
          <button
            type="button"
            onClick={() => change({ dokument: "", wer: "", von: "", bis: "" })}
            className="h-(--control-h) rounded-md border border-border px-4 font-medium text-sm hover:bg-subtle"
          >
            {m.accesses_filter_reset()}
          </button>
        )}
      </div>
      {dokument && <p className="m-0 text-sm">{m.accesses_one_document()}</p>}
      {log.error && (
        <p role="alert" className="m-0 text-danger text-sm">
          {log.error.message}
        </p>
      )}
      {log.data && !log.data.gesamt && (
        <EmptyState title={m.accesses_none()} text={filtered ? m.accesses_none_filter() : ""} />
      )}
      {!!log.data?.eintraege.length && (
        <section aria-label={m.accesses_title()} className="rounded-lg border border-border">
          <AccessEntries entries={log.data.eintraege} withDocument />
        </section>
      )}
      {log.data && (
        <Pagination
          seite={page}
          seiten={Math.ceil(log.data.gesamt / log.data.proSeite)}
          gesamt={log.data.gesamt}
          proSeite={log.data.proSeite}
          blaettern={(p) => change({ seite: String(p) })}
        />
      )}
    </div>
  );
}
