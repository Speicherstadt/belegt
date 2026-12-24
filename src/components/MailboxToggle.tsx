import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Quelle } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";

/** Abruf eines Postfachs aus- und wieder einschalten; der Weg, wenn das Protokoll der Aktionen das Entfernen sperrt */
export function MailboxToggle({ quelle }: { quelle: Quelle }) {
  const queryClient = useQueryClient();
  const schalten = useMutation({
    mutationFn: () => api.quelleSchalten(quelle.id, !quelle.aktiv),
    onSettled: () => queryClient.invalidateQueries(),
  });
  return (
    <>
      <button
        type="button"
        onClick={() => !schalten.isPending && schalten.mutate()}
        aria-busy={schalten.isPending}
        aria-label={(quelle.aktiv ? m.mailboxes_off_named : m.mailboxes_on_named)({ name: quelle.name })}
        className="h-10 pointer-coarse:h-11 rounded-md border border-border px-3 font-medium hover:bg-subtle"
      >
        {quelle.aktiv ? m.mailboxes_off() : m.mailboxes_on()}
      </button>
      {schalten.error && (
        <p role="alert" className="m-0 w-full text-danger">
          {schalten.error.message}
        </p>
      )}
    </>
  );
}
