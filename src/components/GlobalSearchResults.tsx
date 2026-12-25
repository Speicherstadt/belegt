import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type ArchiveView, EMPTY_VIEW, viewToParams } from "../../shared/archive-view.ts";
import { api } from "../lib/api.ts";
import { tag as tagText } from "../lib/format.ts";
import { documentKeys } from "../lib/keys.ts";
import { useCorrespondents, useDocumentTypes, useTags } from "../lib/queries.ts";
import { searchErrorText } from "../lib/search-error.ts";
import { m } from "../paraglide/messages.js";

const HOECHSTENS = 5;
/** Die ersten Einträge, deren Name den Text enthält */
const passende = (eintraege: { id: string; name: string }[] | undefined, text: string) =>
  (eintraege ?? []).filter((e) => e.name.toLowerCase().includes(text.toLowerCase())).slice(0, HOECHSTENS);

/** Suchparameter des Archivs für eine Ansicht mit nur dieser Angabe */
const archiv = (teil: Partial<ArchiveView>) => viewToParams({ ...EMPTY_VIEW, ...teil });

function Gruppe({ titel, children }: { titel: string; children: ReactNode }) {
  return (
    <li className="flex flex-col">
      <span className="px-3 pt-2 pb-1 font-medium text-muted text-xs">{titel}</span>
      <ul className="m-0 flex list-none flex-col p-0">{children}</ul>
    </li>
  );
}

const eintrag = "flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:bg-subtle";

/**
 * Die Treffer unter der Suche in der Kopfzeile; solange waiting gilt, noch ohne Anfrage nach Dokumenten. fertig schließt
 * sie, wenn jemand einem Link folgt
 */
export function GlobalSearchResults({
  suche,
  waiting,
  fertig,
}: {
  suche: string;
  waiting: boolean;
  fertig: () => void;
}) {
  const dokumente = useQuery({
    queryKey: documentKeys.quickSearch(suche),
    queryFn: () => api.dokumente(suche, "alle", "", 1, HOECHSTENS, "treffer"),
    staleTime: 10_000,
    enabled: !waiting,
  });
  const tags = useTags();
  const korrespondenten = useCorrespondents();
  const typen = useDocumentTypes();

  const gefunden = dokumente.data?.eintraege ?? [];
  const ordnung: {
    titel: string;
    treffer: { id: string; name: string }[];
    ansicht: (id: string) => Partial<ArchiveView>;
  }[] = [
    { titel: m.filter_tags(), treffer: passende(tags.data, suche), ansicht: (id) => ({ tags: [id] }) },
    {
      titel: m.global_search_parties(),
      treffer: passende(korrespondenten.data, suche),
      ansicht: (korrespondent) => ({ korrespondent }),
    },
    {
      titel: m.global_search_doctypes(),
      treffer: passende(typen.data, suche),
      ansicht: (dokumenttyp) => ({ dokumenttyp }),
    },
  ];
  const nichts =
    !gefunden.length && !ordnung.some((g) => g.treffer.length) && !waiting && !dokumente.isFetching && !dokumente.error;

  return (
    <div className="absolute top-11 right-0 left-0 z-30 rounded-lg border border-border bg-bg p-1 shadow-lg">
      <ul
        aria-label={m.global_search_results()}
        className="m-0 flex max-h-[70vh] list-none flex-col overflow-y-auto p-0"
      >
        {!!gefunden.length && (
          <Gruppe titel={m.global_search_documents()}>
            {gefunden.map((d) => (
              <li key={d.id}>
                <Link to="/dokumente/$id" params={{ id: d.id }} onClick={fertig} className={eintrag}>
                  <span className="min-w-0 flex-1 truncate">{d.titel ?? d.dateiname ?? m.unnamed()}</span>
                  <span className="text-muted text-xs tabular-nums">{tagText(d.eingegangenAm)}</span>
                </Link>
              </li>
            ))}
          </Gruppe>
        )}
        {ordnung
          .filter((g) => g.treffer.length)
          .map((g) => (
            <Gruppe key={g.titel} titel={g.titel}>
              {g.treffer.map((e) => (
                <li key={e.id}>
                  <Link to="/archiv" search={archiv(g.ansicht(e.id))} onClick={fertig} className={eintrag}>
                    {e.name}
                  </Link>
                </li>
              ))}
            </Gruppe>
          ))}
        {dokumente.error && (
          <li className="px-3 py-2 text-red-700 text-sm dark:text-red-400">{searchErrorText(dokumente.error)}</li>
        )}
        {nichts && <li className="px-3 py-2 text-muted text-sm">{m.global_search_none()}</li>}
        <li className="border-border border-t">
          <Link to="/archiv" search={archiv({ suche })} onClick={fertig} className={eintrag}>
            {m.global_search_all({ suche })}
          </Link>
        </li>
      </ul>
    </div>
  );
}
