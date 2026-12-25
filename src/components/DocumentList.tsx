import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type ArchiveView, EMPTY_VIEW, sortOf, withSort } from "../../shared/archive-view.ts";
import { parseMailSearch } from "../../shared/mail-search.ts";
import { canEdit, canWrite } from "../../shared/roles.ts";
import { api, type Doppelt, type Gruppe } from "../lib/api.ts";
import type { MailImportErgebnis } from "../lib/api-dokumente.ts";
import { listeMerken } from "../lib/blaettern.ts";
import { accessKeys, documentKeys, organizationKeys } from "../lib/keys.ts";
import { filterParameter } from "../lib/ordnung.ts";
import { searchErrorText } from "../lib/search-error.ts";
import { m } from "../paraglide/messages.js";
import { ArchiveFilters } from "./ArchiveFilters.tsx";
import { CameraButton } from "./CameraButton.tsx";
import { type Auswahl, DocumentGrid, DocumentTable } from "./DocumentTable.tsx";
import { ListOptions } from "./ListOptions.tsx";
import { EmptyState } from "./PageHeader.tsx";
import { Pagination } from "./Pagination.tsx";
import { AuswahlMeldung, SelectionBar } from "./SelectionBar.tsx";
import { UploadDuplicates } from "./UploadDuplicates.tsx";

type Darstellung = "liste" | "kacheln" | "kompakt";
const DARSTELLUNG = "belegt.darstellung.liste";

/** Liste, Kacheln oder kompakte Kacheln, je Browser gemerkt; ohne Speicher (privates Fenster) die Liste */
function gemerkteDarstellung(): Darstellung {
  try {
    const wert = localStorage.getItem(DARSTELLUNG);
    return wert === "kacheln" || wert === "kompakt" ? wert : "liste";
  } catch {
    return "liste";
  }
}

/** Was der Import von Mails ergeben hat, über alle gewählten Dateien */
function MailImportResult({ results }: { results: MailImportErgebnis[] }) {
  const count = (of: (r: MailImportErgebnis) => number) => results.reduce((n, r) => n + of(r), 0);
  const unread = count((r) => r.nichtGelesen ?? 0);
  const empty = count((r) => r.leer ?? 0);
  return (
    <p role="status" className="m-0 text-sm">
      {m.import_result({ neu: String(count((r) => r.neu.length)), doppelt: String(count((r) => r.doppelt.length)) })}
      {unread > 0 && ` ${m.import_unread({ anzahl: String(unread) })}`}
      {empty > 0 && ` ${m.import_empty({ anzahl: String(empty) })}`}
      {results.some((r) => r.unvollstaendig) && <span className="block"> {m.import_incomplete()}</span>}
    </p>
  );
}

/** Merkt die Reihenfolge der Liste für das Blättern auf der Dokumentseite */
function useRememberedOrder(entries: { id: string }[] | undefined) {
  useEffect(() => {
    if (!entries) return;
    listeMerken({ ids: entries.map((d) => d.id), zurueck: window.location.pathname + window.location.search });
  }, [entries]);
}

/**
 * Liste der Dokumente mit Suche, Filter nach Aufbewahrung und, für den Inhaber, Upload. Suche, Filter, Sortierung und
 * Darstellung stehen in ansicht; im Archiv kommt sie aus der Adresse (src/pages/ArchivePage.tsx), im Eingang ist sie
 * nur Zustand der Seite.
 */
export function DocumentList({
  suchbar,
  leer,
  feste,
  kamera = false,
  ansicht,
  setAnsicht,
}: {
  suchbar: boolean;
  leer: { title: string; text: string };
  /** Feste Gruppe ohne Filter, etwa „offen“ für den Eingang */
  feste?: Gruppe;
  /** Knopf „Foto aufnehmen“ (Eingang) */
  kamera?: boolean;
  ansicht: ArchiveView;
  setAnsicht: (a: ArchiveView) => void;
}) {
  const { suche, proSeite } = ansicht;
  const sortierung = sortOf(ansicht);
  const gruppe = feste ?? ansicht.gruppe;
  // Markiert wird nur, was im Text steht, nicht „von:“ und die übrigen Kürzel
  const suchtext = parseMailSearch(suche).text;
  const queryClient = useQueryClient();
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const felder = useQuery({ queryKey: organizationKeys.fields, queryFn: api.felder, enabled: !feste });
  const parameter = feste ? "" : filterParameter(ansicht, felder.data ?? []);
  // Seite ab 1; eine andere Suche, Gruppe oder ein anderer Filter beginnt wieder vorn
  const [seiteWahl, setSeiteWahl] = useState({ seite: 1, fuer: "" });
  const abfrage = JSON.stringify([suche, gruppe, parameter, proSeite, sortierung]);
  const seite = seiteWahl.fuer === abfrage ? seiteWahl.seite : 1;
  const abfrageDaten = useQuery({
    queryKey: documentKeys.list(suche, gruppe, parameter, seite, proSeite, sortierung),
    queryFn: () => api.dokumente(suche, gruppe, parameter, seite, proSeite, sortierung),
    placeholderData: keepPreviousData,
  });
  const liste = { ...abfrageDaten, data: abfrageDaten.data?.eintraege };
  const gesamt = abfrageDaten.data?.gesamt ?? 0;
  const seiten = Math.max(1, Math.ceil(gesamt / proSeite));
  const blaettern = (neu: number) => setSeiteWahl({ seite: neu, fuer: abfrage });
  useRememberedOrder(abfrageDaten.isPlaceholderData ? undefined : liste.data);
  // Ist die Seite leer geworden (etwa nach dem Einordnen im Eingang), zur letzten mit Einträgen
  const leereSeite = !abfrageDaten.isPlaceholderData && liste.data?.length === 0 && seite > 1;
  useEffect(() => {
    if (leereSeite) setSeiteWahl({ seite: seiten, fuer: abfrage });
  }, [leereSeite, seiten, abfrage]);
  // Suche oder Filter machen aus „leer“ ein „keine Treffer“ (DESIGN.md, Leerzustand); im Eingang gibt es keine
  const filterAktiv = !!suche.trim() || (!feste && (gruppe !== "alle" || parameter !== ""));
  // Zeigt der Leerzustand „Dokument hochladen“, ist der Knopf in der Leiste nur zweitrangig: genau eine Hauptaktion
  // Platzhalter (keepPreviousData) gehören zur vorigen Abfrage und sagen nichts über den neuen Filter
  const leer0 = liste.data?.length === 0 && seite === 1 && !abfrageDaten.isPlaceholderData;
  const leerMitUpload = leer0 && !filterAktiv;
  const [auswahl, setAuswahl] = useState<Set<string>>(new Set());
  const [sammelMeldung, setSammelMeldung] = useState<string | null>(null);
  // Mails einlesen und PDFs zusammenfügen nur der Inhaber; hochladen und sammeln auch Mitarbeiter mit bearbeiten
  const schreiben = canWrite(ich.data?.role);
  const bearbeiten = canEdit(ich.data);
  // Gewählt ist nur, was die Liste gerade zeigt; ein anderer Filter oder eine andere Seite nimmt nichts Unsichtbares mit
  const gewaehlteEintraege = (liste.data ?? []).filter((d) => auswahl.has(d.id));
  const ausgewaehlt = gewaehlteEintraege.map((d) => d.id);
  const alleGewaehlt = !!liste.data?.length && ausgewaehlt.length === liste.data.length;
  const umschalten = (id: string) => {
    setSammelMeldung(null);
    setAuswahl((vorher) => {
      const neu = new Set(vorher);
      if (!neu.delete(id)) neu.add(id);
      return neu;
    });
  };
  const [gemerkt, setGemerkt] = useState<Darstellung>(gemerkteDarstellung);
  const darstellung = ansicht.darstellung ?? gemerkt;
  const darstellen = (d: Darstellung) => {
    setGemerkt(d);
    if (ansicht.darstellung) setAnsicht({ ...ansicht, darstellung: d });
    try {
      localStorage.setItem(DARSTELLUNG, d);
    } catch {}
  };
  // Wählen darf jede Rolle: herunterladen als ZIP darf jede, sammeln nur, wer bearbeitet
  const auswahlFuerListe: Auswahl = {
    waehlbar: true,
    gewaehlt: auswahl,
    umschalten,
    alleGewaehlt,
    alleUmschalten: () => {
      setSammelMeldung(null);
      setAuswahl(alleGewaehlt ? new Set() : new Set((liste.data ?? []).map((d) => d.id)));
    },
  };
  const eingabe = useRef<HTMLInputElement>(null);
  const suchEingabe = useRef<HTMLInputElement>(null);
  const uploadKnopf = useRef<HTMLButtonElement>(null);
  const mailEingabe = useRef<HTMLInputElement>(null);
  const mailImport = useMutation({
    mutationFn: async (dateien: File[]) => {
      const ergebnisse: MailImportErgebnis[] = [];
      for (const datei of dateien) ergebnisse.push(await api.mailsImportieren(datei));
      return ergebnisse;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: documentKeys.lists }),
  });
  const hochladen = useMutation({
    // Dateien, die schon im Archiv liegen, legt der Server nicht noch einmal an; sie stehen danach mit Link da
    mutationFn: async (dateien: File[]) => {
      const doppelt: Doppelt[] = [];
      for (const datei of dateien) {
        const r = await api.hochladen(datei);
        if (r.doppelt) doppelt.push(r.doppelt);
      }
      return doppelt;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: documentKeys.lists }),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        {suchbar && (
          <label className="flex h-10 min-w-0 flex-1 basis-full items-center gap-2 rounded-md border border-border px-3 text-sm focus-within:border-fg sm:basis-auto">
            <span className="sr-only">{m.archive_search()}</span>
            <input
              ref={suchEingabe}
              type="search"
              value={suche}
              onChange={(e) => setAnsicht({ ...ansicht, suche: e.target.value })}
              placeholder={m.archive_search()}
              className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted"
            />
          </label>
        )}
        {bearbeiten && (
          <>
            <input
              ref={eingabe}
              type="file"
              data-testid="upload"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const dateien = [...(e.target.files ?? [])];
                e.target.value = "";
                if (dateien.length) hochladen.mutate(dateien);
              }}
            />
            <button
              ref={uploadKnopf}
              type="button"
              onClick={() => !hochladen.isPending && eingabe.current?.click()}
              aria-busy={hochladen.isPending}
              className={`h-10 rounded-md px-4 font-medium text-sm ${leerMitUpload ? "border border-border hover:bg-subtle" : "bg-primary text-onprimary"}`}
            >
              {hochladen.isPending ? m.upload_busy() : m.upload()}
            </button>
            {kamera && <CameraButton />}
          </>
        )}
        {schreiben && (
          <>
            <input
              ref={mailEingabe}
              type="file"
              multiple
              accept=".eml,.mbox,.pst,.ost,message/rfc822,application/mbox"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              data-testid="mail-import"
              onChange={(e) => {
                const dateien = [...(e.target.files ?? [])];
                e.target.value = "";
                if (dateien.length) mailImport.mutate(dateien);
              }}
            />
            <button
              type="button"
              onClick={() => mailEingabe.current?.click()}
              disabled={mailImport.isPending}
              className="h-10 rounded-md border border-border px-4 font-medium text-sm hover:bg-subtle disabled:opacity-60"
            >
              {mailImport.isPending ? m.import_mails_busy() : m.import_mails()}
            </button>
          </>
        )}
        <fieldset className="m-0 flex gap-1 border-0 p-0">
          <legend className="sr-only">{m.view_label()}</legend>
          {(["liste", "kacheln", "kompakt"] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={darstellung === d}
              onClick={() => darstellen(d)}
              className="h-10 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-onprimary"
            >
              {d === "liste" ? m.view_list() : d === "kacheln" ? m.view_grid() : m.view_compact()}
            </button>
          ))}
        </fieldset>
      </div>
      {!feste && <ArchiveFilters ansicht={ansicht} setAnsicht={setAnsicht} />}
      {!feste && <ListOptions ansicht={{ ...ansicht, darstellung }} setAnsicht={setAnsicht} />}
      {liste.error && (
        <p role="alert" className="m-0 text-red-700 text-sm dark:text-red-400">
          {searchErrorText(liste.error)}
        </p>
      )}
      {mailImport.data && <MailImportResult results={mailImport.data} />}
      {mailImport.error && (
        <p role="alert" className="m-0 text-red-700 text-sm dark:text-red-400">
          {m.upload_failed({ meldung: mailImport.error.message })}
        </p>
      )}
      {hochladen.error && (
        <p role="alert" className="m-0 text-red-700 text-sm dark:text-red-400">
          {m.upload_failed({ meldung: hochladen.error.message })}
        </p>
      )}
      {hochladen.data && <UploadDuplicates doppelt={hochladen.data} />}
      {ausgewaehlt.length > 0 && (
        <SelectionBar
          gewaehlt={ausgewaehlt}
          gewaehlteEintraege={gewaehlteEintraege}
          eintraege={bearbeiten ? liste.data : undefined}
          zusammenfuegen={
            schreiben ? [...auswahl].flatMap((id) => gewaehlteEintraege.filter((d) => d.id === id)) : undefined
          }
          aufheben={() => setAuswahl(new Set())}
          fertig={(meldung) => {
            setAuswahl(new Set());
            setSammelMeldung(meldung);
          }}
        />
      )}
      {sammelMeldung && !ausgewaehlt.length && (
        <AuswahlMeldung meldung={sammelMeldung} schliessen={() => setSammelMeldung(null)} />
      )}
      {leer0 && (
        <EmptyState
          bereich={filterAktiv ? undefined : feste === "offen" ? "/eingang" : "/archiv"}
          title={
            !filterAktiv
              ? leer.title
              : suche.trim()
                ? m.archive_no_match_title({ suche: suche.trim() })
                : m.archive_no_match_title_filter()
          }
          text={filterAktiv ? m.archive_no_match_text() : leer.text}
        >
          {filterAktiv ? (
            <button
              type="button"
              onClick={() => {
                // Der Knopf verschwindet mit dem Zurücksetzen; der Fokus soll nicht auf body fallen
                suchEingabe.current?.focus();
                setAnsicht({
                  ...EMPTY_VIEW,
                  sortierung: ansicht.sortierung,
                  proSeite: ansicht.proSeite,
                  darstellung: ansicht.darstellung,
                });
              }}
              className="mt-2 h-10 rounded-md bg-primary px-4 font-medium text-onprimary text-sm"
            >
              {m.archive_reset_filter()}
            </button>
          ) : (
            bearbeiten && (
              <button
                type="button"
                onClick={() => {
                  // Nach dem Hochladen ist der Leerzustand weg; der Fokus geht auf den bleibenden Knopf oben
                  uploadKnopf.current?.focus();
                  if (!hochladen.isPending) eingabe.current?.click();
                }}
                aria-busy={hochladen.isPending}
                className="mt-2 h-10 rounded-md bg-primary px-4 font-medium text-onprimary text-sm"
              >
                {m.archive_empty_upload()}
              </button>
            )
          )}
        </EmptyState>
      )}
      {!!liste.data?.length &&
        (darstellung !== "liste" ? (
          <DocumentGrid
            eintraege={liste.data}
            auswahl={auswahlFuerListe}
            suche={suchtext}
            kompakt={darstellung === "kompakt"}
          />
        ) : (
          <DocumentTable
            eintraege={liste.data}
            auswahl={auswahlFuerListe}
            suche={suchtext}
            sortierung={sortierung}
            sortieren={feste ? undefined : (s) => setAnsicht(withSort(ansicht, s))}
          />
        ))}
      <Pagination seite={seite} seiten={seiten} gesamt={gesamt} proSeite={proSeite} blaettern={blaettern} />
      {/* Die Auswahlleiste schwebt unten; Platz, damit sie die letzten Einträge nicht verdeckt */}
      {ausgewaehlt.length > 0 && <div aria-hidden="true" className="h-(--auswahl-platz)" />}
    </div>
  );
}
