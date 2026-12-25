import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { COMPANY_FOLDERS, type CompanyFolder, type CompanyFolderChoice } from "../../shared/api/operations.ts";
import { ApiFehler, api, type CompanyMailboxList, type CompanyProvider } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { COMPANY_TEXTS } from "./company-providers.ts";
import { feldKlasse, knopf } from "./MailboxAnlegenTeile.tsx";
import { Meldung } from "./Meldung.tsx";

type Eintrag = CompanyMailboxList["postfaecher"][number];
type Ergebnis = { angebunden: number; fehler: { id: string; adresse: string; grund: string }[] };

const haken = "flex min-h-10 pointer-coarse:min-h-11 items-center gap-2 text-sm";
/** Ab so vielen Postfächern gibt es ein Suchfeld */
const SEARCH_FROM = 10;

/**
 * Auswählbar, solange es noch da ist und nicht schon alle Ordner abgerufen werden: Auch ein Postfach mit Posteingang und
 * Gesendetem kann einen neuen Ordner für Gesendetes haben, und nach dem Deaktivieren von „alle Ordner“ gehen einzelne
 */
export const isSelectable = (p: Eintrag) => !p.verschwundenAm && p.alleOrdner !== "aktiv";

/** Frei: Von der Wahl fehlt sicher etwas; nur diese nimmt „Alle freien auswählen“ */
export const isFree = (p: Eintrag, alles: boolean) =>
  isSelectable(p) && (alles ? !p.alleOrdner : !(p.ordner.includes("INBOX") && p.ordner.some((o) => o !== "INBOX")));

function reasonOf(err: unknown): string {
  if (!(err instanceof ApiFehler)) return String(err);
  if (err.grund === "anmeldung") return m.company_mail_err_mailbox_access();
  return err.grund === "ordner" ? m.company_mail_err_mailbox_folder() : err.message;
}

/** Bindet Postfächer nacheinander an; ein Fehler bei einem hält die übrigen nicht auf */
export async function connectAll(
  wahl: Pick<Eintrag, "id" | "adresse">[],
  ordner: CompanyFolderChoice,
  verbinden: typeof api.connectCompanyMailbox,
  fortschritt: (n: number) => void,
): Promise<Ergebnis> {
  const ergebnis: Ergebnis = { angebunden: 0, fehler: [] };
  for (const [i, p] of wahl.entries()) {
    try {
      await verbinden(p.id, ordner);
      ergebnis.angebunden++;
    } catch (err) {
      ergebnis.fehler.push({ id: p.id, adresse: p.adresse, grund: reasonOf(err) });
    }
    fortschritt(i + 1);
  }
  return ergebnis;
}

function MailboxRow({
  anbieter,
  p,
  waehlbar,
  an,
  gesperrt,
  setAn,
}: {
  anbieter: CompanyProvider;
  p: Eintrag;
  waehlbar: boolean;
  an: boolean;
  gesperrt: boolean;
  setAn: () => void;
}) {
  const aktive = p.ordner.filter((o) => !p.deaktiviert.includes(o));
  const stand = [
    p.alleOrdner &&
      (p.alleOrdner === "aktiv" ? m.company_mail_connected : m.company_mail_deactivated)({
        ordner: m.mailboxes_all_folders(),
      }),
    aktive.length > 0 && m.company_mail_connected({ ordner: aktive.join(", ") }),
    p.deaktiviert.length > 0 && m.company_mail_deactivated({ ordner: p.deaktiviert.join(", ") }),
    p.verschwundenAm
      ? m.company_mail_status_gone({ anbieter: COMPANY_TEXTS[anbieter].name })
      : !p.gesehen && m.company_mail_status_new(),
  ].filter(Boolean);
  const text = (
    <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
      <span className="font-medium">{p.name}</span>
      <span className="text-muted">
        {p.adresse}
        {stand.length > 0 && ` · ${stand.join(" · ")}`}
      </span>
    </span>
  );
  return (
    <li className="py-2">
      {waehlbar ? (
        <label className={haken}>
          <input type="checkbox" className="size-5 shrink-0" checked={an} disabled={gesperrt} onChange={setAn} />
          {text}
        </label>
      ) : (
        <div className={`${haken} pl-7`}>{text}</div>
      )}
    </li>
  );
}

/** Ergebnis nach dem Anbinden: Zahl der angebundenen als Zeile, gescheiterte mit Grund als Meldung */
function ConnectResult({ ergebnis }: { ergebnis: Ergebnis }) {
  const huelle = useRef<HTMLDivElement>(null);
  const zeile = useRef<HTMLParagraphElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: je Ergebnis einmal
  useEffect(() => (huelle.current ?? zeile.current)?.focus(), [ergebnis]);
  return (
    <>
      {ergebnis.angebunden > 0 && (
        <p ref={zeile} role="status" tabIndex={-1} className="m-0 text-sm">
          {m.company_mail_connect_ok({ anzahl: ergebnis.angebunden })}
        </p>
      )}
      {ergebnis.fehler.length > 0 && (
        <Meldung
          eingebettet
          huelle={huelle}
          was={m.company_mail_connect_failed({ anzahl: ergebnis.fehler.length })}
          verloren={m.company_mail_connect_failed_lost()}
        >
          <ul className="m-0 pl-5">
            {ergebnis.fehler.map((f) => (
              <li key={f.id} className="[overflow-wrap:anywhere]">
                {f.adresse}: {f.grund}
              </li>
            ))}
          </ul>
          <p className="m-0">{m.company_mail_connect_failed_do()}</p>
        </Meldung>
      )}
    </>
  );
}

/** Was archiviert wird: alle Ordner (Vorgabe, damit nichts still fehlt) oder nur Posteingang und Gesendet */
function FolderChoice({
  anbieter,
  alles,
  setAlles,
  ordner,
  setOrdner,
  gesperrt,
}: {
  anbieter: CompanyProvider;
  alles: boolean;
  setAlles: (ja: boolean) => void;
  ordner: readonly CompanyFolder[];
  setOrdner: (o: CompanyFolder[]) => void;
  gesperrt: boolean;
}) {
  const id = useId();
  const texte = COMPANY_TEXTS[anbieter];
  return (
    <fieldset disabled={gesperrt} className="m-0 flex flex-col border-0 p-0">
      <legend className="p-0 font-medium text-sm">{m.company_mail_folders()}</legend>
      {[true, false].map((ja) => (
        <label key={String(ja)} className={haken}>
          <input
            type="radio"
            name={id}
            className="size-5 shrink-0"
            checked={alles === ja}
            onChange={() => setAlles(ja)}
            aria-describedby={`${id}-hilfe`}
          />
          {ja ? texte.alleOrdner() : texte.einzelne()}
        </label>
      ))}
      {!alles && (
        <div className="flex flex-wrap gap-x-6 pl-7">
          {COMPANY_FOLDERS.map((o) => (
            <label key={o} className={haken}>
              <input
                type="checkbox"
                className="size-5"
                checked={ordner.includes(o)}
                onChange={() => setOrdner(COMPANY_FOLDERS.filter((x) => ordner.includes(x) !== (x === o)))}
              />
              {o === "posteingang" ? m.company_mail_inbox() : m.company_mail_sent()}
            </label>
          ))}
        </div>
      )}
      <p id={`${id}-hilfe`} className="m-0 text-muted text-sm">
        {alles ? texte.alleOrdnerHilfe() : texte.einzelneHilfe()}
      </p>
    </fieldset>
  );
}

/** Postfächer der Firma mit Häkchen, was archiviert wird, und „n Postfächer anbinden“ */
export function CompanyMailboxPicker({ anbieter, postfaecher }: { anbieter: CompanyProvider; postfaecher: Eintrag[] }) {
  const id = useId();
  const queryClient = useQueryClient();
  const [suche, setSuche] = useState("");
  const [auswahl, setAuswahl] = useState<ReadonlySet<string>>(new Set());
  const [ordner, setOrdner] = useState<readonly CompanyFolder[]>(COMPANY_FOLDERS);
  const [alles, setAlles] = useState(true);
  const [stand, setStand] = useState(0);
  const wahl = postfaecher.filter((p) => auswahl.has(p.id) && isSelectable(p));
  const anbinden = useMutation({
    mutationFn: () => connectAll(wahl, alles ? "alle" : [...ordner], api.connectCompanyMailbox, setStand),
    onSuccess: (r) => setAuswahl(new Set(r.fehler.map((f) => f.id))),
    onSettled: () => queryClient.invalidateQueries(),
  });
  const laeuft = anbinden.isPending;
  const gesucht = suche.trim().toLowerCase();
  const sichtbar = postfaecher.filter((p) => `${p.name} ${p.adresse}`.toLowerCase().includes(gesucht));
  const freie = sichtbar.filter((p) => isFree(p, alles));
  const alle = freie.length > 0 && freie.every((p) => auswahl.has(p.id));
  const umschalten = (ids: string[], an: boolean) => {
    const neu = new Set(auswahl);
    for (const x of ids) an ? neu.add(x) : neu.delete(x);
    setAuswahl(neu);
  };
  const bereit = wahl.length > 0 && (alles || ordner.length > 0);

  return (
    <div className="flex flex-col gap-3">
      <h3 id={`${id}-titel`} className="m-0 font-semibold text-sm">
        {m.company_mail_choose()}
      </h3>
      {postfaecher.length >= SEARCH_FROM && (
        <input
          type="search"
          value={suche}
          onChange={(e) => setSuche(e.target.value)}
          aria-label={m.company_mail_search()}
          placeholder={m.company_mail_search()}
          className={`${feldKlasse} max-w-xl`}
        />
      )}
      {freie.length > 1 && (
        <label className={`${haken} font-medium`}>
          <input
            type="checkbox"
            className="size-5 shrink-0"
            checked={alle}
            disabled={laeuft}
            onChange={() =>
              umschalten(
                freie.map((p) => p.id),
                !alle,
              )
            }
          />
          {m.company_mail_all()}
        </label>
      )}
      {sichtbar.length === 0 && <p className="m-0 text-sm">{m.company_mail_search_none()}</p>}
      <ul
        aria-labelledby={`${id}-titel`}
        className="m-0 flex max-h-96 list-none flex-col divide-y divide-border overflow-y-auto border-border border-y p-0"
      >
        {sichtbar.map((p) => (
          <MailboxRow
            key={p.id}
            anbieter={anbieter}
            p={p}
            waehlbar={isSelectable(p)}
            an={auswahl.has(p.id)}
            gesperrt={laeuft}
            setAn={() => umschalten([p.id], !auswahl.has(p.id))}
          />
        ))}
      </ul>
      <FolderChoice
        anbieter={anbieter}
        alles={alles}
        setAlles={setAlles}
        ordner={ordner}
        setOrdner={setOrdner}
        gesperrt={laeuft}
      />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <button
          type="button"
          disabled={!bereit && !laeuft}
          aria-busy={laeuft}
          aria-describedby={`${id}-stand`}
          onClick={() => {
            if (laeuft) return;
            setStand(0);
            anbinden.mutate();
          }}
          className="inline-flex h-10 pointer-coarse:h-11 items-center justify-center rounded-md bg-primary px-4 font-medium text-onprimary text-sm pointer-coarse:text-base disabled:opacity-50"
        >
          {laeuft ? m.company_mail_connecting() : m.company_mail_connect({ anzahl: wahl.length })}
        </button>
        <p id={`${id}-stand`} role="status" className="m-0 text-muted text-sm">
          {laeuft
            ? m.company_mail_progress({ stand: String(stand), gesamt: String(wahl.length) })
            : !bereit && m.company_mail_connect_none()}
        </p>
      </div>
      {anbinden.data && !laeuft && <ConnectResult ergebnis={anbinden.data} />}
    </div>
  );
}

/** Neue und verschwundene Postfächer, bis der Inhaber den Hinweis bestätigt */
export function CompanyMailboxNotice({
  anbieter,
  postfaecher,
  bestaetigt,
}: {
  anbieter: CompanyProvider;
  postfaecher: Eintrag[];
  bestaetigt: () => void;
}) {
  const queryClient = useQueryClient();
  const bestaetigen = useMutation({
    mutationFn: api.markMailboxesSeen,
    onSuccess: bestaetigt,
    onSettled: () => queryClient.invalidateQueries(),
  });
  const offen = postfaecher.filter((p) => !p.gesehen);
  if (offen.length === 0) return null;
  const weg = offen.filter((p) => p.verschwundenAm);
  const neu = offen.length - weg.length;
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg bg-subtle p-4 text-sm">
      {neu > 0 && <p className="m-0">{m.company_mail_new({ anzahl: neu, anbieter: COMPANY_TEXTS[anbieter].name })}</p>}
      {weg.length > 0 && (
        <p className="m-0 [overflow-wrap:anywhere]">
          {m.company_mail_gone({ anzahl: weg.length })} {weg.map((p) => p.adresse).join(", ")}
        </p>
      )}
      <button
        type="button"
        onClick={() => bestaetigen.mutate(offen.slice(0, 1000).map((p) => p.id))}
        disabled={bestaetigen.isPending}
        className={`${knopf} bg-bg`}
      >
        {m.company_mail_seen()}
      </button>
      {bestaetigen.error && (
        <p role="alert" className="m-0 text-danger">
          {bestaetigen.error.message}
        </p>
      )}
    </div>
  );
}
