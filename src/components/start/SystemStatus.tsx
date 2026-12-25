import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api, type ImportStatus, type Start } from "../../lib/api.ts";
import { zeitpunkt } from "../../lib/format.ts";
import { auditKeys } from "../../lib/keys.ts";
import { m } from "../../paraglide/messages.js";
import { SealBadge, VERALTET_STUNDEN } from "../SealBadge.tsx";
import { BereichSymbol } from "../Symbole.tsx";
import { Explain } from "../WasIstDas.tsx";

const STATUS: Record<ImportStatus, () => string> = {
  wartet: () => m.paperless_status_wartet(),
  laeuft: () => m.paperless_status_laeuft(),
  fertig: () => m.paperless_status_fertig(),
  abgebrochen: () => m.paperless_status_abgebrochen(),
  fehler: () => m.paperless_status_fehler(),
};

const kachel = "flex flex-col gap-2 rounded-lg border border-border p-4";
const fehler = "m-0 text-red-700 text-sm dark:text-red-400";
/** Ein langer Wert (etwa der Name des Zeitstempeldienstes) bricht um, statt die Karte zu sprengen */
const umbruch = "[overflow-wrap:anywhere]";

/** Zustand der Quellen: Postfächer mit letztem Abruf oder Fehler, Eingangsordner, letzter Lauf aus Paperless-ngx */
export function SourceStatus({ quellen }: { quellen: NonNullable<Start["quellen"]> }) {
  const leer = !quellen.postfaecher.length && !quellen.ordner && !quellen.paperless;
  return (
    <section aria-labelledby="start-quellen" className={kachel}>
      <h2 id="start-quellen" className="m-0 flex items-center gap-2 font-semibold text-base">
        <BereichSymbol bereich="/quellen" className="size-4 text-muted" />
        {m.start_sources()}
      </h2>
      {leer && <p className="m-0 text-muted text-sm">{m.start_sources_none()}</p>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
        {quellen.postfaecher.map((p) => (
          <li key={p.id} className="flex flex-col">
            <span className="font-medium">{p.name}</span>
            {!p.aktiv ? (
              <span className="text-muted">{m.start_source_inactive()}</span>
            ) : p.letzterFehler ? (
              <span className={fehler}>{m.start_source_error({ meldung: p.letzterFehler })}</span>
            ) : (
              <span className="text-muted">
                {p.letzterAbruf ? m.start_source_fetched({ zeit: zeitpunkt(p.letzterAbruf) }) : m.start_source_never()}
              </span>
            )}
            {p.refusedMails > 0 && (
              <span className={fehler}>
                {m.mailboxes_refused({ anzahl: String(p.refusedMails) })}
                {p.aktiv && ` ${m.mailboxes_refused_retry()}`}
              </span>
            )}
          </li>
        ))}
        {quellen.ordner && (
          <li className="flex flex-col">
            <span className="font-medium">{m.start_folder()}</span>
            <span className="text-muted">
              {quellen.ordner.letzterEingang
                ? m.start_folder_last({ zeit: zeitpunkt(quellen.ordner.letzterEingang) })
                : m.start_folder_never()}
            </span>
          </li>
        )}
        {quellen.paperless && (
          <li className="flex flex-col">
            <span className="font-medium">{m.start_paperless()}</span>
            <span className={quellen.paperless.status === "fehler" ? fehler : "text-muted"}>
              {m.start_paperless_run({
                status: STATUS[quellen.paperless.status as ImportStatus]?.() ?? quellen.paperless.status,
                uebernommen: String(quellen.paperless.uebernommen),
                fehler: String(quellen.paperless.fehler),
                zeit: zeitpunkt(quellen.paperless.zeitpunkt),
              })}
            </span>
          </li>
        )}
      </ul>
      <Link to="/quellen" className="text-sm underline underline-offset-2">
        {m.start_sources_link()}
      </Link>
    </section>
  );
}

/**
 * Der letzte gespeicherte Lauf der Prüfung von Hash-Kette, Kopf und Siegeln und der letzte Zeitstempel, aus /api/kette;
 * die Prüfung selbst läuft im Worker, auf Wunsch des Inhabers sofort
 */
export function ChainStatus({ inhaber }: { inhaber: boolean }) {
  const queryClient = useQueryClient();
  const kette = useQuery({ queryKey: auditKeys.chain, queryFn: api.kette });
  const jetzt = useMutation({
    mutationFn: api.ketteJetztPruefen,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: auditKeys.chain }),
  });
  const lauf = kette.data?.lauf;
  const z = kette.data?.zeitstempel;
  const veraltet = !!lauf && Date.now() - new Date(lauf.geprueftAm).getTime() > VERALTET_STUNDEN * 3_600_000;
  return (
    <section aria-labelledby="start-kette" className={`${kachel} @container`}>
      <h2 id="start-kette" className="m-0 flex items-center gap-2 font-semibold text-base">
        <BereichSymbol bereich="/pruefung" className="size-4 text-muted" />
        {m.start_chain()}
      </h2>
      {kette.error && <p className={fehler}>{kette.error.message}</p>}
      <SealBadge gross />
      {kette.data && (
        <dl className="m-0 grid grid-cols-1 items-baseline gap-x-3 gap-y-1 text-sm @xs:grid-cols-[auto_minmax(0,1fr)]">
          <Explain term="chain" row>
            {(knopf, satz) => (
              <>
                <dt className="flex items-center text-muted not-first:mt-2 @xs:not-first:mt-0">
                  {m.start_chain_result()}
                  {knopf}
                </dt>
                {lauf ? (
                  <dd className={`${lauf.ok ? "m-0" : fehler} font-medium ${umbruch}`}>
                    {lauf.ok ? m.start_chain_ok() : m.start_chain_findings({ anzahl: String(lauf.befunde) })}
                  </dd>
                ) : (
                  <dd className={`m-0 ${umbruch}`}>{m.start_chain_never()}</dd>
                )}
                {satz}
              </>
            )}
          </Explain>
          {lauf && (
            <>
              <dt className="not-first:mt-2 text-muted @xs:not-first:mt-0">{m.start_chain_checked()}</dt>
              <dd className={`${veraltet ? fehler : ""} m-0 ${umbruch}`}>
                {m.start_chain_checked_value({ zeit: zeitpunkt(lauf.geprueftAm), eintraege: String(lauf.eintraege) })}
                {veraltet && ` ${m.start_chain_stale()}`}
              </dd>
            </>
          )}
          <dt className="not-first:mt-2 text-muted @xs:not-first:mt-0">{m.start_timestamp()}</dt>
          <dd className={`m-0 ${umbruch}`}>
            {z ? m.start_timestamp_value({ zeit: zeitpunkt(z.zeit), dienst: z.dienst }) : m.start_timestamp_none()}
          </dd>
        </dl>
      )}
      {/* Knopf und Link in einer Zeile, damit die Kachel nicht höher wird als ihre Nachbarn */}
      <div className="flex flex-wrap items-center gap-3">
        {inhaber && (
          <button
            type="button"
            onClick={() => jetzt.mutate()}
            disabled={jetzt.isPending}
            className="h-9 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle disabled:opacity-60"
          >
            {jetzt.isPending ? m.start_chain_busy() : m.start_chain_now()}
          </button>
        )}
        <Link to="/pruefung" className="text-sm underline underline-offset-2">
          {m.start_chain_link()}
        </Link>
      </div>
      {jetzt.error && <p className={fehler}>{jetzt.error.message}</p>}
    </section>
  );
}
