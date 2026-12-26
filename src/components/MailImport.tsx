import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { MailImportErgebnis } from "../lib/api-dokumente.ts";
import { importMails, type MailImport } from "../lib/import-mails.ts";
import { documentKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { UploadFailures } from "./UploadFailures.tsx";

export function useMailImport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: importMails,
    onSettled: () => queryClient.invalidateQueries({ queryKey: documentKeys.lists }),
  });
}

/** Knopf „Mails importieren“ für EML, MBOX, PST und OST */
export function MailImportButton({ mailImport }: { mailImport: ReturnType<typeof useMailImport> }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept=".eml,.mbox,.pst,.ost,message/rfc822,application/mbox"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="mail-import"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) mailImport.mutate(files);
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={mailImport.isPending}
        className="h-10 rounded-md border border-border px-4 font-medium text-sm hover:bg-subtle disabled:opacity-60"
      >
        {mailImport.isPending ? m.import_mails_busy() : m.import_mails()}
      </button>
    </>
  );
}

/** Was der Import ergeben hat, über alle gewählten Dateien, und welche gescheitert sind */
export function MailImportResult({ done: { results, failed } }: { done: MailImport }) {
  const count = (of: (r: MailImportErgebnis) => number) => results.reduce((n, r) => n + of(r), 0);
  const unread = count((r) => r.nichtGelesen ?? 0);
  const empty = count((r) => r.leer ?? 0);
  return (
    <>
      {results.length > 0 && (
        <p role="status" className="m-0 text-sm">
          {m.import_result({
            neu: String(count((r) => r.neu.length)),
            doppelt: String(count((r) => r.doppelt.length)),
          })}
          {unread > 0 && ` ${m.import_unread({ anzahl: String(unread) })}`}
          {empty > 0 && ` ${m.import_empty({ anzahl: String(empty) })}`}
          {results.some((r) => r.unvollstaendig) && <span className="block"> {m.import_incomplete()}</span>}
        </p>
      )}
      <UploadFailures failed={failed} text={m.import_failed_file} />
    </>
  );
}
