import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { isReturnFolder, type MailReturn, type MailView, RETURN_FOLDER } from "../../shared/api/documents.ts";
import { ApiFehler, api, type Quelle } from "../lib/api.ts";
import { documentKeys, mailboxKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

const FIELD = "h-10 pointer-coarse:h-11 w-full min-w-0 rounded-md border border-border bg-bg px-3 font-normal";
const BUTTON = "h-10 pointer-coarse:h-11 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle";

/** Aktive Postfächer, in die Belegt schreiben darf, jedes einmal: Je Postfach kann es mehrere Quellen geben */
export function returnTargets(sources: Quelle[]): Quelle[] {
  const active = sources.filter((q) => q.aktiv && q.ablage);
  return active.filter((q, i) => active.findIndex((o) => o.benutzer === q.benutzer && o.host === q.host) === i);
}

/**
 * Vorauswahl: das einzige Postfach oder das einzige, das in der Mail steht. Sonst keins, damit die Mail nicht durch einen
 * schnellen Klick im Postfach einer anderen Person landet
 */
export function suggestedTarget(targets: Quelle[], mail: MailView): string {
  if (targets.length === 1) return targets[0]!.id;
  const addresses = [mail.von, ...mail.an, ...(mail.kopie ?? [])].map((a) => a?.toLowerCase());
  const named = targets.filter((q) => addresses.includes(q.benutzer.toLowerCase()));
  return named.length === 1 ? named[0]!.id : "";
}

/** Was nach dem Zurücklegen dasteht */
export function ReturnResult({ result }: { result: MailReturn }) {
  const target = { ordner: result.ordner, postfach: result.postfach };
  return (
    <div role="status" className="flex flex-col gap-2 text-sm [overflow-wrap:anywhere]">
      <p className="m-0">
        {result.ergebnis === "abgelegt" ? m.mail_return_done(target) : m.mail_return_existing(target)}
      </p>
      {result.ergebnis === "vorhanden" && result.unveraendert === null && (
        <p className="m-0 text-muted">{m.mail_return_compared()}</p>
      )}
      {result.unveraendert === false && <p className="m-0 text-muted">{m.mail_return_rewritten()}</p>}
    </div>
  );
}

/** Wahl von Postfach und Ordner */
function ReturnFields({
  targets,
  target,
  onTarget,
}: {
  targets: Quelle[];
  target: string;
  onTarget: (id: string) => void;
}) {
  const id = useId();
  const folders = useQuery({
    queryKey: mailboxKeys.folders(target),
    queryFn: () => api.quelleOrdner(target),
    enabled: target !== "",
    retry: false,
  });
  const sameUser = (q: Quelle) => targets.filter((o) => o.benutzer === q.benutzer).length > 1;
  return (
    <>
      <label className="flex min-w-0 flex-col gap-1.5 font-medium text-sm">
        {m.mail_return_mailbox()}
        <select required value={target} onChange={(e) => onTarget(e.target.value)} className={FIELD}>
          {target === "" && <option value="">{m.mail_return_choose()}</option>}
          {targets.map((q) => (
            <option key={q.id} value={q.id}>
              {sameUser(q) ? `${q.benutzer} (${q.host})` : q.benutzer}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1.5 font-medium text-sm">
        {m.mail_return_folder()}
        {/* Mit dem Postfach neu: Ein gewählter Ordner gilt nur dort */}
        <select
          key={target}
          name="ordner"
          aria-describedby={folders.error ? `${id}-ordner` : undefined}
          className={FIELD}
        >
          <option value="">{m.mail_return_folder_default({ ordner: RETURN_FOLDER })}</option>
          {folders.data?.ordner
            .filter((o) => !o.papierkorb && !isReturnFolder(o.pfad))
            .map((o) => (
              <option key={o.id} value={o.id}>
                {o.pfad}
              </option>
            ))}
        </select>
        {folders.error && (
          <span id={`${id}-ordner`} className="font-normal text-muted">
            {m.mail_return_folders_failed({ meldung: folders.error.message })}
          </span>
        )}
      </label>
    </>
  );
}

const namesBcc = (err: unknown) => err instanceof ApiFehler && err.grund === "blindkopien";

/** Vor dem Ablegen: Das Original nennt Blindkopien, und wer das Postfach liest, sieht sie dann */
export function BccWarning() {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-md border border-border bg-subtle p-3 text-sm">
      <p className="m-0">{m.mail_return_bcc_warning()}</p>
      <label className="flex items-start gap-2 font-medium">
        <input name="blindkopien" type="checkbox" required className="mt-0.5 size-4 shrink-0" />
        {m.mail_return_bcc_confirm()}
      </label>
    </div>
  );
}

function ReturnDialog({ dokumentId, mail, onClose }: { dokumentId: string; mail: MailView; onClose: () => void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const sources = useQuery({ queryKey: mailboxKeys.mailboxes, queryFn: api.quellen });
  const [chosen, setChosen] = useState<string | null>(null);
  const targets = returnTargets(sources.data ?? []);
  const target = chosen ?? suggestedTarget(targets, mail);
  // Der Server prüft das Original auf Blindkopien; danach bleibt die Warnung stehen, bis der Dialog zu ist
  const [warned, setWarned] = useState(false);
  const putBack = useMutation({
    mutationFn: api.mailZuruecklegen,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: documentKeys.history(dokumentId) }),
    onError: (err) => namesBcc(err) && setWarned(true),
  });
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const error = namesBcc(putBack.error) ? null : putBack.error;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const folder = String(form.get("ordner") ?? "");
    putBack.mutate({
      id: dokumentId,
      quelleId: target,
      ordner: folder || null,
      blindkopienBestaetigt: form.has("blindkopien"),
    });
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-titel`}
      aria-describedby={putBack.data ? undefined : `${id}-hinweis`}
      onClose={onClose}
      // Solange es läuft, bleibt der Dialog offen: Das Ergebnis soll man sehen
      onCancel={(e) => putBack.isPending && e.preventDefault()}
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-lg border border-border bg-bg p-5 text-fg backdrop:bg-black/50"
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <h2 id={`${id}-titel`} className="m-0 font-semibold text-lg">
          {m.mail_return_title()}
        </h2>
        {!putBack.data && (
          <p id={`${id}-hinweis`} className="m-0 text-sm">
            {mail.journalbericht ? m.mail_return_hint_report() : m.mail_return_hint()}
          </p>
        )}
        {putBack.data ? (
          <ReturnResult result={putBack.data} />
        ) : sources.data && !targets.length ? (
          <p className="m-0 text-sm">{m.mail_return_none()}</p>
        ) : (
          <ReturnFields targets={targets} target={target} onTarget={setChosen} />
        )}
        {warned && !putBack.data && <BccWarning />}
        {(error || sources.error) && (
          <p role="alert" className="m-0 text-red-700 text-sm [overflow-wrap:anywhere] dark:text-red-400">
            {error?.message ?? m.mail_return_mailboxes_failed({ meldung: sources.error!.message })}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={putBack.isPending}
            onClick={() => dialog.current?.close()}
            className={`${BUTTON} disabled:opacity-60`}
          >
            {putBack.data ? m.mail_return_close() : m.confirm_cancel()}
          </button>
          {!putBack.data && (
            <button
              type="submit"
              disabled={putBack.isPending || !targets.length}
              aria-busy={putBack.isPending}
              className="h-10 pointer-coarse:h-11 rounded-md bg-primary px-4 font-medium text-onprimary text-sm disabled:opacity-60"
            >
              {putBack.isPending ? m.mail_return_running() : m.mail_return_submit()}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** Legt eine archivierte Mail in ein eingerichtetes Postfach zurück; nur für den Inhaber (docs/mail-aktionen.md) */
export function MailReturnButton({ dokumentId, mail }: { dokumentId: string; mail: MailView }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`${BUTTON} self-start`}>
        {m.mail_return_button()}
      </button>
      {open && <ReturnDialog dokumentId={dokumentId} mail={mail} onClose={() => setOpen(false)} />}
    </>
  );
}
