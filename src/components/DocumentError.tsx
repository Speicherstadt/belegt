import { ACCESS_NOT_LOGGED } from "../../shared/access-log.ts";
import { ApiFehler } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { ErneutVersuchen, Meldung } from "./Meldung.tsx";
import { EmptyState } from "./PageHeader.tsx";

/**
 * Ob der Fehler die Seite ersetzt, obwohl das Dokument schon geladen war: Wer es nicht mehr sehen darf, wo es fehlt oder
 * wo sich der Zugriff nicht protokollieren ließ, bleibt kein Inhalt stehen. Jede andere Störung behält Seite und Eingaben
 */
export const hidesDocument = (error: Error) =>
  error instanceof ApiFehler && ([401, 403, 404].includes(error.status) || error.code === ACCESS_NOT_LOGGED);

/** Das Nachladen scheiterte, das Dokument steht noch da: ruhig gemeldet, mit neuem Versuch */
export function RefreshFailed({ error, retry }: { error: Error | null; retry: () => void }) {
  if (!error) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 rounded-lg bg-subtle px-4 py-2 text-sm">
      <p className="m-0">{m.doc_refresh_failed()}</p>
      <button type="button" onClick={retry} className="min-h-(--control-h) font-medium underline underline-offset-2">
        {m.offline_retry()}
      </button>
    </div>
  );
}

/** Warum ein Dokument nicht kam: Nur bei 404 gibt es das nicht, sonst nennt die Seite den Grund und lässt es noch einmal versuchen */
export function DocumentError({ error, retry }: { error: Error; retry: () => void }) {
  const answer = error instanceof ApiFehler ? error : undefined;
  if (answer?.status === 404) return <EmptyState title={m.doc_not_found()} text="" />;
  // Ohne Hinweis vom Server selbst (Netz, Seite eines Proxys) steht der Rohtext unter „Details“
  const hint = answer?.code === ACCESS_NOT_LOGGED ? m.access_log_not_logged() : !answer?.ohneHinweis && answer?.message;
  return (
    <Meldung
      was={m.doc_load_failed()}
      verloren={hint || m.server_down_text()}
      details={hint ? undefined : error.message}
    >
      <ErneutVersuchen onClick={retry} />
    </Meldung>
  );
}
