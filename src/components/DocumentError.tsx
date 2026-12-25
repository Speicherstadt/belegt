import { ACCESS_NOT_LOGGED } from "../../shared/access-log.ts";
import { ApiFehler } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { ErneutVersuchen, Meldung } from "./Meldung.tsx";
import { EmptyState } from "./PageHeader.tsx";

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
