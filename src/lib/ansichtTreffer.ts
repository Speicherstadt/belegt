import { useQuery } from "@tanstack/react-query";
import { type ArchiveView, type SortOrder, sortOf, viewFromParams } from "../../shared/archive-view.ts";
import { api, type GespeicherteAnsicht } from "./api.ts";
import { documentKeys, organizationKeys } from "./keys.ts";
import { filterParameter } from "./ordnung.ts";

/** Kachel und Seitenleiste zeigen, was neu ist: „Beste Treffer“ gibt es erst in der geöffneten Ansicht */
export function tileSort(view: Pick<ArchiveView, "suche" | "sortierung">): SortOrder {
  const sort = sortOf(view);
  return sort === "treffer" ? "neu" : sort;
}

/**
 * Die ersten Treffer einer gespeicherten Ansicht und ihre Gesamtzahl. Startseite und Seitenleiste fragen dasselbe ab
 * und teilen sich so den Cache: eine Anfrage je Ansicht
 */
export function useAnsichtTreffer(ansicht: GespeicherteAnsicht) {
  const a = viewFromParams(ansicht.parameter);
  const sort = tileSort(a);
  const felder = useQuery({ queryKey: organizationKeys.fields, queryFn: api.felder, enabled: !!a.feld });
  const parameter = filterParameter(a, felder.data ?? []);
  return useQuery({
    queryKey: documentKeys.list(a.suche, a.gruppe, parameter, 1, 5, sort),
    queryFn: () => api.dokumente(a.suche, a.gruppe, parameter, 1, 5, sort),
    enabled: !a.feld || !!felder.data,
  });
}
