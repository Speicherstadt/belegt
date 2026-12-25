import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo } from "react";
import { canWrite, type Role } from "../../shared/roles.ts";
import { DocumentAccesses } from "../components/AccessLog.tsx";
import { Classification } from "../components/Classification.tsx";
import { Deletion } from "../components/Deletion.tsx";
import { Derivations } from "../components/Derivations.tsx";
import { DocumentDetails, DocumentFacts } from "../components/DocumentDetails.tsx";
import { DocumentError, hidesDocument, RefreshFailed } from "../components/DocumentError.tsx";
import { DocumentOrdnung } from "../components/DocumentOrdnung.tsx";
import { EInvoice } from "../components/EInvoice.tsx";
import { Forwardings } from "../components/Forwardings.tsx";
import { MailSection } from "../components/MailSection.tsx";
import { Notes } from "../components/Notes.tsx";
import { OpenWith } from "../components/OpenWith.tsx";
import { OriginalDownload } from "../components/OriginalDownload.tsx";
import { PageEditor } from "../components/PageEditor.tsx";
import { PageHeader } from "../components/PageHeader.tsx";
import { PdfPages } from "../components/PdfPages.tsx";
import { TAB, TAB_LIST } from "../components/Reiter.tsx";
import { extensionActive, RetentionExtension } from "../components/RetentionExtension.tsx";
import { SealBadge } from "../components/SealBadge.tsx";
import { ShareLinks } from "../components/ShareLinks.tsx";
import { Similar } from "../components/Similar.tsx";
import { api, archivfassungUrl, dateiUrl, nachweisUrl } from "../lib/api.ts";
import { ausEingang, listeLesen, nachbarn } from "../lib/blaettern.ts";
import { isTyping } from "../lib/keyboard.ts";
import { accessKeys, documentKeys } from "../lib/keys.ts";
import { useScrollToActive } from "../lib/scroll-active.ts";
import { vorschauVon } from "../lib/vorschau.ts";
import { m } from "../paraglide/messages.js";

const REITER = ["einordnung", "notizen", "weiteres", "verlauf"] as const;
type Reiter = (typeof REITER)[number];
const REITER_LABEL: Record<Reiter, () => string> = {
  einordnung: () => m.doc_tab_classification(),
  notizen: () => m.doc_tab_notes(),
  weiteres: () => m.doc_tab_more(),
  verlauf: () => m.doc_tab_history(),
};

/** Tasten zum Blättern gelten nicht, solange jemand tippt */
const tipptGerade = (e: KeyboardEvent) => e.altKey || e.ctrlKey || e.metaKey || isTyping(e);

const knopf = "flex h-9 items-center rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle";

type Doc = Awaited<ReturnType<typeof api.dokument>>;

/** Tags und Felder; je Dokument neu eingehängt, damit beim Blättern keine Eingabe stehen bleibt */
function TagsAndFields({ d, geloescht }: { d: Doc; geloescht: boolean }) {
  return (
    <DocumentOrdnung
      key={d.id}
      dokumentId={d.id}
      ordnung={{ tags: d.tags, dokumenttyp: d.dokumenttyp, korrespondent: d.korrespondent, felder: d.felder }}
      geloescht={geloescht}
    />
  );
}

/** Die Reiter der rechten Spalte; der gewählte steht in der Adresse */
function DocumentTabs({ id, tabs, active }: { id: string; tabs: Reiter[]; active: Reiter }) {
  const row = useScrollToActive<HTMLDivElement>(active);
  return (
    <div className="flex border-border border-b">
      <div ref={row} role="tablist" aria-label={m.doc_tabs_label()} className={TAB_LIST}>
        {tabs.map((r) => (
          <Link
            key={r}
            role="tab"
            aria-selected={active === r}
            to="/dokumente/$id"
            params={{ id }}
            search={r === "einordnung" ? {} : { reiter: r }}
            replace
            className={TAB}
          >
            {REITER_LABEL[r]()}
          </Link>
        ))}
      </div>
    </div>
  );
}

/** Was man seltener braucht, zugeklappt am Ende des Reiters „Einordnung“; je Dokument neu eingehängt */
function CollapsedCards({ d, role, geloescht }: { d: Doc; role: Role | undefined; geloescht: boolean }) {
  return (
    <>
      {!geloescht && (
        <RetentionExtension
          key={d.id}
          dokumentId={d.id}
          einordnung={d.einordnung}
          verlaengerung={d.verlaengerung ?? null}
        />
      )}
      <DocumentFacts key={`angaben-${d.id}`} d={d} />
      {!geloescht && d.mimeType === "application/pdf" && canWrite(role) && (
        <PageEditor key={`seiten-${d.id}`} dokumentId={d.id} />
      )}
    </>
  );
}

/** Reiter „Weiteres“: teilen, weitergeben, Ableitungen, ähnliche Dokumente und die Löschung */
function MoreTab({ d, role, geloescht }: { d: Doc; role: Role | undefined; geloescht: boolean }) {
  // Solange eine Verlängerung gilt, gibt es nichts zu beantragen (der Server lehnte es ab); ein Antrag bleibt sichtbar
  const verlaengert = extensionActive(d.verlaengerung) && !d.loeschung;
  return (
    <>
      {!geloescht && role === "inhaber" && <ShareLinks key={d.id} dokumentId={d.id} />}
      {(role === "inhaber" || role === "steuerberatung") && <Forwardings dokumentId={d.id} />}
      <Derivations dokumentId={d.id} schreiben={!geloescht && canWrite(role)} />
      {!geloescht && <Similar dokumentId={d.id} />}
      {!verlaengert && (
        <Deletion dokumentId={d.id} einordnung={d.einordnung} vormalsAnders={d.vormalsAnders} loeschung={d.loeschung} />
      )}
    </>
  );
}

/** Reiter „Verlauf“: Angaben zum Dokument und, für den Inhaber, wer darauf zugriff */
function HistoryTab({ d, role }: { d: Doc; role: Role | undefined }) {
  return (
    <>
      <DocumentDetails d={d} />
      {role === "inhaber" && <DocumentAccesses key={d.id} dokumentId={d.id} />}
    </>
  );
}

/** Original, durchsuchbare Fassung und Nachweis herunterladen, „Öffnen mit …“ */
function Downloads({ d }: { d: Doc }) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <OriginalDownload d={d} className={knopf} />
      {d.archivfassung && (
        <a href={archivfassungUrl(d.id)} download className={knopf}>
          {m.doc_download_searchable()}
        </a>
      )}
      <a href={nachweisUrl(d.id)} className={knopf} title={m.doc_proof_pdf_hint()}>
        {m.doc_proof_pdf()}
      </a>
      <OpenWith dokumentId={d.id} mimeType={d.mimeType} />
    </div>
  );
}

/** Die Vorschau, beim Scrollen stehend */
function Preview({ d, geloescht }: { d: Doc; geloescht: boolean }) {
  const vorschau = geloescht ? null : vorschauVon(d);
  // Die Seiten scrollen in ihrem Bereich, damit die Vorschau neben den Reitern stehen bleibt
  const rahmen = "h-[calc(100vh-14rem)] min-h-96 rounded";
  return (
    <section
      aria-label={m.doc_preview()}
      className="min-w-0 rounded-lg border border-border bg-subtle p-3 lg:sticky lg:top-4"
    >
      {vorschau?.art === "seiten" && (
        <>
          {vorschau.fassung === "ansicht" && <p className="m-0 mb-3 text-muted text-sm">{m.doc_derived_view()}</p>}
          {vorschau.fassung === "archivfassung" && (
            <p className="m-0 mb-3 text-muted text-sm">{m.doc_searchable_view()}</p>
          )}
          <PdfPages key={d.id} dokumentId={d.id} fassung={vorschau.fassung} className={rahmen} />
        </>
      )}
      {vorschau?.art === "bild" && (
        <img
          src={dateiUrl(d.id, true)}
          alt={d.dateiname ?? m.unnamed()}
          className="mx-auto max-h-[calc(100vh-14rem)]"
        />
      )}
      {!vorschau && <p className="m-0 text-muted text-sm">{m.doc_no_preview()}</p>}
    </section>
  );
}

/**
 * Ein Dokument: links die Vorschau, groß und beim Scrollen stehend; rechts Reiter für Einordnung, Notizen, Weiteres und
 * Verlauf. Der Reiter steht in der Adresse. Kommt man aus einer Liste, blättern ← und → (auch als Tasten) darin
 */
export function DocumentPage() {
  const { id } = useParams({ from: "/app/dokumente/$id" });
  const search = useSearch({ strict: false }) as { reiter?: string; schnell?: string };
  // Schnellmodus des Eingangs: bleibt beim Blättern, endet im leeren Eingang
  const schnell = search.schnell === "1";
  const navigate = useNavigate();
  const router = useRouter();
  const reiter: Reiter = REITER.includes(search.reiter as Reiter) ? (search.reiter as Reiter) : "einordnung";
  const dok = useQuery({ queryKey: documentKeys.detail(id), queryFn: () => api.dokument(id) });
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const liste = listeLesen();
  const { vorher, weiter, stelle, anzahl } = nachbarn(liste, id);
  // Zurück in die Liste, aus der man kam; sonst ins Archiv
  const zurueck = anzahl && liste ? liste.zurueck : `${import.meta.env.BASE_URL}archiv`;
  // Was beim Blättern in der Adresse bleibt: der Reiter und der Schnellmodus
  const folge = useMemo(
    () => ({ ...(reiter === "einordnung" ? {} : { reiter }), ...(schnell ? { schnell: "1" } : {}) }),
    [reiter, schnell],
  );
  const eingangsweg = ausEingang(liste, id, schnell);
  const oeffnen = (ziel: string) => void navigate({ to: "/dokumente/$id", params: { id: ziel }, search: folge });

  useEffect(() => {
    function taste(e: KeyboardEvent) {
      if (tipptGerade(e)) return;
      const ziel = e.key === "ArrowLeft" ? vorher : e.key === "ArrowRight" ? weiter : null;
      if (!ziel) return;
      e.preventDefault();
      void navigate({ to: "/dokumente/$id", params: { id: ziel }, search: folge });
    }
    window.addEventListener("keydown", taste);
    return () => window.removeEventListener("keydown", taste);
  }, [vorher, weiter, folge, navigate]);

  if (dok.error && (!dok.data || hidesDocument(dok.error)))
    return <DocumentError error={dok.error} retry={() => void dok.refetch()} />;
  if (!dok.data) return <p className="text-muted text-sm">{m.loading()}</p>;
  const d = dok.data;
  const geloescht = !!d.loeschung?.bestaetigtAm;
  const offen = !d.einordnung;

  const inhalt: Record<Reiter, ReactNode> = {
    einordnung: (
      <>
        {!geloescht && (
          <Classification
            key={d.einordnung?.id ?? "neu"}
            dokumentId={d.id}
            einordnung={d.einordnung}
            eingang={d.eingegangenAm}
            dokumenttyp={d.dokumenttyp}
            korrespondent={d.korrespondent}
            weiter={
              offen && weiter
                ? () => oeffnen(weiter)
                : offen && eingangsweg
                  ? () => void navigate({ to: "/eingang" })
                  : undefined
            }
            ausEingang={offen && eingangsweg}
            schnell={schnell && offen}
          />
        )}
        <TagsAndFields d={d} geloescht={geloescht} />
        <MailSection
          dokumentId={d.id}
          isMail={d.mimeType === "message/rfc822"}
          role={ich.data?.role}
          deleted={geloescht}
        />
        <EInvoice dokumentId={d.id} />
        <CollapsedCards d={d} role={ich.data?.role} geloescht={geloescht} />
      </>
    ),
    notizen: ich.data && ich.data.role !== "pruefer" && (
      <Notes dokumentId={d.id} ich={ich.data} geloescht={geloescht} />
    ),
    weiteres: <MoreTab d={d} role={ich.data?.role} geloescht={geloescht} />,
    verlauf: <HistoryTab d={d} role={ich.data?.role} />,
  };
  const reiterSichtbar = REITER.filter((r) => r !== "notizen" || (ich.data && ich.data.role !== "pruefer"));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <a
          href={zurueck}
          onClick={(e) => {
            e.preventDefault();
            router.history.push(zurueck);
          }}
          className="text-muted text-sm underline-offset-2 hover:underline"
        >
          {m.doc_back()}
        </a>
        {anzahl > 1 && (
          <nav aria-label={m.doc_nav_label()} className="flex items-center gap-2 text-sm">
            <button
              type="button"
              disabled={!vorher}
              onClick={() => vorher && oeffnen(vorher)}
              aria-label={m.doc_nav_prev()}
              title={m.doc_nav_prev()}
              className={`${knopf} disabled:opacity-40`}
            >
              ←
            </button>
            <span className="text-muted tabular-nums">
              {m.doc_nav_position({ stelle: String(stelle), anzahl: String(anzahl) })}
            </span>
            <button
              type="button"
              disabled={!weiter}
              onClick={() => weiter && oeffnen(weiter)}
              aria-label={m.doc_nav_next()}
              title={m.doc_nav_next()}
              className={`${knopf} disabled:opacity-40`}
            >
              →
            </button>
          </nav>
        )}
      </div>
      <RefreshFailed error={dok.error} retry={() => void dok.refetch()} />
      <PageHeader title={d.einordnung?.titel ?? d.dateiname ?? m.unnamed()} intro={m.doc_unchanged()} />
      {/* Der Zustand der Siegel; Mitarbeiter fragen die Prüfung nicht ab (der Server lehnt sie ab) */}
      {ich.data && ich.data.role !== "mitarbeiter" && <SealBadge />}
      {!geloescht && <Downloads d={d} />}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
        <Preview d={d} geloescht={geloescht} />
        <div className="flex min-w-0 flex-col gap-4">
          <DocumentTabs id={d.id} tabs={reiterSichtbar} active={reiter} />
          <div role="tabpanel" aria-label={REITER_LABEL[reiter]()} className="flex flex-col gap-5">
            {inhalt[reiter]}
          </div>
        </div>
      </div>
    </div>
  );
}
