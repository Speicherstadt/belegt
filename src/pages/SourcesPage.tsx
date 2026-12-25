import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ApiTokens } from "../components/ApiTokens.tsx";
import { CompanyMailboxes } from "../components/CompanyMailboxes.tsx";
import { Mailboxes } from "../components/Mailboxes.tsx";
import { PageHeader } from "../components/PageHeader.tsx";
import { PaperlessImport } from "../components/PaperlessImport.tsx";
import { Reiterleiste, useBereich } from "../components/Reiter.tsx";
import { ScannerAnbinden } from "../components/ScannerAnbinden.tsx";
import { Scanning } from "../components/Scanning.tsx";
import { Webhooks } from "../components/Webhooks.tsx";
import { api } from "../lib/api.ts";
import { accessKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

const ALLE = ["postfaecher", "scannen", "umzug", "schnittstelle"] as const;
type Bereich = (typeof ALLE)[number];
const NAMEN: Record<Bereich, () => string> = {
  postfaecher: () => m.sources_tab_mail(),
  scannen: () => m.sources_tab_scan(),
  umzug: () => m.sources_tab_move(),
  schnittstelle: () => m.sources_tab_api(),
};

/** Wo die Regeln stehen; nur für Rollen, die die Seite Workflows im Menü haben */
function RulesHint() {
  return (
    <p className="m-0 text-muted text-sm">
      {m.sources_rules_hint()}{" "}
      <Link to="/workflows" search={{ bereich: "vorschlaege" }} className="text-fg underline underline-offset-2">
        {m.sources_rules_link()}
      </Link>
      .
    </p>
  );
}

/**
 * Wie Dokumente hereinkommen, in Reitern (der Reiter steht in der Adresse, ?bereich=): Postfächer,
 * Scannen, der Umzug aus Paperless-ngx und die Schnittstelle; die letzten beiden nur für den Inhaber
 */
export function SourcesPage() {
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const inhaber = ich.data?.role === "inhaber";
  const bereiche = ALLE.filter((b) => inhaber || (b !== "umzug" && b !== "schnittstelle"));
  const bereich = useBereich(bereiche, "postfaecher");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={m.sources_title()} intro={m.sources_intro()} />
      <Reiterleiste
        pfad="/quellen"
        bereiche={bereiche}
        aktiv={bereich}
        vorgabe="postfaecher"
        namen={NAMEN}
        label={m.sources_tabs_label()}
      />
      <div role="tabpanel" aria-label={NAMEN[bereich]()} className="flex flex-col gap-5">
        {bereich === "postfaecher" && (
          <>
            <Mailboxes />
            {inhaber && <CompanyMailboxes anbieter="microsoft" />}
            {inhaber && <CompanyMailboxes anbieter="google" />}
            {(inhaber || ich.data?.role === "steuerberatung") && <RulesHint />}
          </>
        )}
        {bereich === "scannen" && (
          <>
            <ScannerAnbinden />
            <Scanning />
          </>
        )}
        {bereich === "umzug" && <PaperlessImport />}
        {bereich === "schnittstelle" && (
          <>
            <ApiTokens />
            <Webhooks />
          </>
        )}
      </div>
    </div>
  );
}
