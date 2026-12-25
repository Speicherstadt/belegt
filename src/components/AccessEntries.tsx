import { Link } from "@tanstack/react-router";
import type { AccessKind } from "../../shared/access-log.ts";
import type { AccessEntry } from "../../shared/api/access-log.ts";
import { zeitpunkt } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";

const KIND_LABEL: Record<AccessKind, () => string> = {
  geoeffnet: m.accesses_kind_opened,
  original: m.accesses_kind_original,
  enthaltene_mail: m.accesses_kind_contained_mail,
  durchsuchbar: m.accesses_kind_searchable,
  ansicht: m.accesses_kind_view,
  zip: m.accesses_kind_zip,
  z3: m.accesses_kind_z3,
  oeffnen_mit: m.accesses_kind_open_with,
  zurueckgelegt: m.accesses_kind_returned,
  mcp: m.accesses_kind_mcp,
  workflow: m.accesses_kind_workflow,
};

function who({ art, name, entzogen }: AccessEntry["wer"]): string {
  const text = art === "token" ? m.accesses_token({ name }) : art === "workflow" ? m.accesses_workflow({ name }) : name;
  return entzogen ? m.accesses_withdrawn({ name: text }) : text;
}

/** Zugriffe, neueste zuerst: wer, was und wann; das Dokument nur, wo es nicht ohnehin klar ist */
export function AccessEntries({ entries, withDocument }: { entries: AccessEntry[]; withDocument?: boolean }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0 text-sm">
      {entries.map((e) => (
        <li
          key={e.id}
          className={`flex flex-col gap-1 border-border border-b py-3 last:border-b-0 ${withDocument ? "px-4 md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] md:items-baseline md:gap-4" : ""}`}
        >
          <span className="font-medium [overflow-wrap:anywhere]">{who(e.wer)}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {e.ohneAntwort ? m.accesses_kind_workflow_unanswered() : KIND_LABEL[e.art]()}
            {withDocument && (
              <>
                {": "}
                <Link to="/dokumente/$id" params={{ id: e.dokument.id }} className="underline underline-offset-2">
                  {e.dokument.name ?? m.unnamed()}
                </Link>
                <span className="text-muted">
                  {` · ASN ${e.dokument.asn}`}
                  {e.dokument.geloescht && ` · ${m.accesses_deleted()}`}
                </span>
              </>
            )}
          </span>
          <time dateTime={e.zeit} className="text-muted text-xs tabular-nums">
            {zeitpunkt(e.zeit)}
          </time>
        </li>
      ))}
    </ul>
  );
}
