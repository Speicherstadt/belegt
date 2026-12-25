import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { zeitpunkt } from "../../lib/format.ts";
import { operationKeys } from "../../lib/keys.ts";
import { m } from "../../paraglide/messages.js";

/**
 * Hinweis auf neue Versionen in der Karte „Betrieb“, nur für den Inhaber (docs/betrieb.md#neue-version). Ab Werk aus;
 * was beim Einschalten passiert, steht vor dem Knopf. Bleibt GitHub stumm, ist das kein Fehler von Belegt.
 */
export function VersionNotice() {
  const queryClient = useQueryClient();
  const check = useQuery({ queryKey: operationKeys.versionCheck, queryFn: api.versionCheck });
  const save = useMutation({
    mutationFn: api.saveVersionCheck,
    onSuccess: (saved) => queryClient.setQueryData(operationKeys.versionCheck, saved),
  });
  if (!check.data) return null;
  const { an, installiert, geprueftAm, neu } = check.data;
  return (
    <div className="flex flex-col gap-1 text-sm">
      {neu && (
        <p className="m-0">
          {m.version_new({ neu: neu.version, installiert })}{" "}
          <a href={neu.hinweise} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            {m.version_notes({ neu: neu.version })}
          </a>
        </p>
      )}
      <details>
        <summary className="cursor-pointer py-1 text-muted">
          {an ? m.version_summary_on() : m.version_summary_off()}
        </summary>
        <div className="flex flex-col items-start gap-2 pt-1">
          <p className="m-0">{m.version_explain()}</p>
          {an && !neu && (
            <p className="m-0 text-muted">
              {geprueftAm
                ? m.version_current({ installiert, zeit: zeitpunkt(geprueftAm) })
                : m.version_waiting({ installiert })}
            </p>
          )}
          <button
            type="button"
            onClick={() => save.mutate(!an)}
            disabled={save.isPending}
            className="h-9 rounded-md border border-border px-3 font-medium hover:bg-subtle disabled:opacity-60"
          >
            {an ? m.version_switch_off() : m.version_switch_on()}
          </button>
          {save.error && (
            <p role="alert" className="m-0 text-danger">
              {save.error.message}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
