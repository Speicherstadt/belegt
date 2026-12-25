import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";
import {
  type ArchiveView,
  defaultSort,
  PAGE_SIZE_OPTIONS,
  SORT_ORDERS,
  type SortOrder,
  sortOf,
  viewToParams,
  withSort,
} from "../../shared/archive-view.ts";
import { api } from "../lib/api.ts";
import { accessKeys, startKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { feldKlasse } from "./FieldInput.tsx";
import { SavedViews } from "./SavedViews.tsx";

export const SORTIERUNG_LABEL: Record<SortOrder, () => string> = {
  neu: () => m.sort_newest(),
  alt: () => m.sort_oldest(),
  titel: () => m.sort_title(),
  entstanden: () => m.sort_created(),
  frist: () => m.sort_retention(),
  treffer: () => m.sort_relevance(),
};

const gleich = (a: Record<string, string>, b: Record<string, string>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Eine kompakte Zeile unter den Filtern des Archivs: Sortierung, Einträge je Seite, Darstellung und Ansichten */
export function ListOptions({
  ansicht,
  setAnsicht,
  children,
}: {
  ansicht: ArchiveView;
  setAnsicht: (a: ArchiveView) => void;
  /** Umschalter der Darstellung */
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const ansichten = useQuery({ queryKey: startKeys.views, queryFn: api.ansichten });
  const [speichern, setSpeichern] = useState(false);
  const [verwalten, setVerwalten] = useState(false);
  const eigene = !!ansichten.data?.some((a) => a.eigene);
  const anlegen = useMutation({
    mutationFn: api.ansichtAnlegen,
    onSuccess: () => {
      setSpeichern(false);
      void queryClient.invalidateQueries({ queryKey: startKeys.views });
    },
  });
  const parameter = viewToParams(ansicht);
  const aktuelle = ansichten.data?.find((a) => gleich(a.parameter, parameter));

  function absenden(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    anlegen.mutate({ name: String(f.get("name") ?? ""), parameter, fuerAlle: f.get("fuerAlle") === "on" });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex min-w-0 items-center gap-2 font-medium max-sm:flex-1">
          <span className="max-sm:sr-only">{m.sort_label()}</span>
          <select
            value={sortOf(ansicht)}
            onChange={(e) => setAnsicht(withSort(ansicht, e.target.value as SortOrder))}
            className={`${feldKlasse} max-sm:w-full max-sm:px-2`}
          >
            {SORT_ORDERS.filter((s) => s !== "treffer" || defaultSort(ansicht) === s).map((s) => (
              <option key={s} value={s}>
                {SORTIERUNG_LABEL[s]()}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="sr-only">{m.per_page_label()}</span>
          <select
            value={ansicht.proSeite}
            onChange={(e) => setAnsicht({ ...ansicht, proSeite: Number(e.target.value) })}
            className={`${feldKlasse} max-sm:px-2`}
          >
            {PAGE_SIZE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {m.per_page_option({ anzahl: String(n) })}
              </option>
            ))}
          </select>
        </label>
        {children}
        {aktuelle ? (
          <p className="m-0 flex h-9 items-center text-muted" role="status">
            {m.views_current({ name: aktuelle.name })}
          </p>
        ) : (
          !speichern && (
            <button
              type="button"
              onClick={() => setSpeichern(true)}
              className="h-9 rounded-md border border-border px-3 font-medium hover:bg-subtle max-sm:px-2"
            >
              {m.views_save()}
            </button>
          )
        )}
        {eigene && (
          <button
            type="button"
            aria-expanded={verwalten}
            onClick={() => setVerwalten(!verwalten)}
            className="h-9 rounded-md border border-border px-3 font-medium hover:bg-subtle aria-expanded:bg-subtle max-sm:px-2"
          >
            {m.views_manage()}
          </button>
        )}
      </div>
      {speichern && !aktuelle && (
        <form onSubmit={absenden} className="flex flex-wrap items-end gap-3 text-sm">
          <label className="flex flex-col gap-1.5 font-medium">
            {m.views_name()}
            <input name="name" required maxLength={100} className={feldKlasse} />
          </label>
          {ich.data?.role === "inhaber" && (
            <label className="flex h-9 items-center gap-2">
              <input type="checkbox" name="fuerAlle" className="size-4" />
              {m.views_for_all()}
            </label>
          )}
          <button
            type="submit"
            disabled={anlegen.isPending}
            className="h-9 rounded-md bg-primary px-4 font-medium text-onprimary disabled:opacity-60"
          >
            {m.views_save_confirm()}
          </button>
          <button
            type="button"
            onClick={() => setSpeichern(false)}
            className="h-9 rounded-md border border-border px-3 font-medium hover:bg-subtle max-sm:px-2"
          >
            {m.views_cancel()}
          </button>
          {anlegen.error && (
            <p role="alert" className="m-0 basis-full text-red-700 dark:text-red-400">
              {anlegen.error.message}
            </p>
          )}
        </form>
      )}
      {eigene && verwalten && <SavedViews ansichten={ansichten.data ?? []} />}
    </div>
  );
}
