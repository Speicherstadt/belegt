import { useQuery } from "@tanstack/react-query";
import { sortOf, viewFromParams } from "../../shared/archive-view.ts";
import { api, type GespeicherteAnsicht } from "./api.ts";
import { documentKeys, organizationKeys } from "./keys.ts";
import { filterParameter } from "./ordnung.ts";

/**
 * Die ersten Treffer einer gespeicherten Ansicht und ihre Gesamtzahl. Startseite und Seitenleiste fragen dasselbe ab
 * und teilen sich so den Cache: eine Anfrage je Ansicht
 */
export function useAnsichtTreffer(ansicht: GespeicherteAnsicht) {
  const a = viewFromParams(ansicht.parameter);
  const sort = sortOf(a);
  const felder = useQuery({ queryKey: organizationKeys.fields, queryFn: api.felder, enabled: !!a.feld });
  const parameter = filterParameter(a, felder.data ?? []);
  return useQuery({
    queryKey: documentKeys.list(a.suche, a.gruppe, parameter, 1, 5, sort),
    queryFn: () => api.dokumente(a.suche, a.gruppe, parameter, 1, 5, sort),
    enabled: !a.feld || !!felder.data,
  });
}
