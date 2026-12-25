import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { canEdit } from "../../shared/roles.ts";
import { EmptyState, PageHeader } from "../components/PageHeader.tsx";
import { UploadDuplicates } from "../components/UploadDuplicates.tsx";
import { UploadFailures } from "../components/UploadFailures.tsx";
import { api, type Doppelt } from "../lib/api.ts";
import { groesse } from "../lib/format.ts";
import { accessKeys, documentKeys } from "../lib/keys.ts";
import { isRejected, reasonOf } from "../lib/upload-files.ts";
import { m } from "../paraglide/messages.js";
import { geteilteDateien, geteilteVerwerfen, geteiltHochladen } from "../pwa/teilen.ts";

/**
 * Was vom Handy an Belegt geteilt wurde: erst ansehen, dann mit einem Klick in den Eingang. Bis dahin liegt nichts auf
 * dem Server; der Upload ist derselbe wie beim Hochladen, mit Anmeldung und CSRF-Prüfung.
 */
export function SharePage() {
  const queryClient = useQueryClient();
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const dateien = useQuery({ queryKey: documentKeys.sharedFiles, queryFn: geteilteDateien, gcTime: 0 });
  const fertig = async () => {
    await geteilteVerwerfen();
    await queryClient.invalidateQueries({ queryKey: documentKeys.sharedFiles });
  };
  /** Was der Server nicht annimmt, mit Grund: Es bleibt liegen, bis es verworfen wird, und geht nicht noch einmal hinaus */
  const [rejected, setRejected] = useState<ReadonlyMap<string, string>>(new Map());
  const hochladen = useMutation({
    // Jede angekommene Datei verschwindet sofort aus der Zwischenablage; ein zweiter Versuch lädt nur den Rest hoch
    // Was schon im Archiv liegt, legt der Server nicht an; es zählt trotzdem als erledigt und verlässt die Ablage
    mutationFn: async () => {
      const doppelt: Doppelt[] = [];
      const { uploaded, failed } = await geteiltHochladen(async (datei) => {
        const r = await api.hochladen(datei);
        if (r.doppelt) doppelt.push(r.doppelt);
      }, new Set(rejected.keys()));
      const refused = failed.filter((f) => isRejected(f.error));
      setRejected(new Map([...rejected, ...refused.map((f) => [f.id, reasonOf(f.error)] as const)]));
      return {
        added: uploaded - doppelt.length,
        doppelt,
        failed: failed.filter((f) => !isRejected(f.error)).map((f) => ({ name: f.name, reason: reasonOf(f.error) })),
      };
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: documentKeys.sharedFiles });
      await queryClient.invalidateQueries({ queryKey: documentKeys.lists });
    },
  });
  const verwerfen = useMutation({ mutationFn: fertig });
  const schreiben = canEdit(ich.data);
  const liste = dateien.data ?? [];
  const open = liste.some((d) => !rejected.has(d.id));

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={m.share_title()} intro={m.share_intro()} />
      {!!hochladen.data?.added && (
        <p role="status" className="m-0 flex flex-wrap items-center gap-3 text-sm">
          {m.share_done({ anzahl: String(hochladen.data.added) })}
          <Link to="/eingang" className="font-medium underline underline-offset-2">
            {m.share_to_inbox()}
          </Link>
        </p>
      )}
      {hochladen.data && <UploadDuplicates doppelt={hochladen.data.doppelt} />}
      {dateien.isSuccess && liste.length === 0 && !hochladen.isSuccess && (
        <EmptyState title={m.share_empty_title()} text={m.share_empty_text()} />
      )}
      {liste.length > 0 && (
        <>
          <ul aria-label={m.share_list_label()} className="m-0 flex list-none flex-col gap-2 p-0">
            {liste.map(({ id, file: d }) => (
              <li
                key={id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm"
              >
                <span className="min-w-0 break-all font-medium">{d.name}</span>
                <span className="text-muted tabular-nums">
                  {d.type || "–"} · {groesse(d.size)}
                </span>
                {rejected.has(id) && (
                  <span role="alert" className="basis-full break-words text-red-700 dark:text-red-400">
                    {m.share_rejected({ meldung: rejected.get(id) ?? "" })}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {!schreiben && <p className="m-0 text-sm">{m.share_owner_only()}</p>}
          <div className="flex flex-wrap gap-3">
            {schreiben && open && (
              <button
                type="button"
                onClick={() => hochladen.mutate()}
                disabled={hochladen.isPending}
                className="h-10 rounded-md bg-primary px-4 font-medium text-onprimary text-sm disabled:opacity-60"
              >
                {hochladen.isPending ? m.share_busy() : m.share_upload()}
              </button>
            )}
            <button
              type="button"
              onClick={() => verwerfen.mutate()}
              disabled={hochladen.isPending}
              className="h-10 rounded-md border border-border px-4 font-medium text-sm hover:bg-subtle disabled:opacity-60"
            >
              {m.share_discard()}
            </button>
          </div>
        </>
      )}
      {hochladen.data && <UploadFailures failed={hochladen.data.failed} />}
      {hochladen.error && (
        <p role="alert" className="m-0 text-red-700 text-sm dark:text-red-400">
          {m.share_failed({ meldung: hochladen.error.message })}
        </p>
      )}
    </div>
  );
}
