import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { canWrite } from "../../shared/roles.ts";
import { EmptyState, PageHeader } from "../components/PageHeader.tsx";
import { Reiterleiste, useBereich } from "../components/Reiter.tsx";
import { Rules } from "../components/Rules.tsx";
import { WorkflowForm } from "../components/workflows/WorkflowForm.tsx";
import { WorkflowList } from "../components/workflows/WorkflowList.tsx";
import { WorkflowRuns } from "../components/workflows/WorkflowRuns.tsx";
import { api } from "../lib/api.ts";
import { accessKeys, workflowKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

const abschnitt = "flex flex-col gap-3";

function NeuKnopf({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-9 shrink-0 rounded-md bg-primary px-4 font-medium text-onprimary text-sm"
    >
      + {m.workflows_new()}
    </button>
  );
}

const TABS = ["workflows", "vorschlaege"] as const;
const TAB_LABEL: Record<(typeof TABS)[number], () => string> = {
  workflows: () => m.workflows_tab_workflows(),
  vorschlaege: () => m.workflows_tab_suggestions(),
};

/**
 * Was Belegt mit neuen Dokumenten tut, in zwei Reitern (?bereich=): Workflows handeln, Regeln schlagen nur vor. Beides
 * sieht, wer die Seite sieht; anlegen und ändern darf nur der Inhaber
 */
export function WorkflowsPage() {
  const tab = useBereich(TABS, "workflows");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={m.workflows_title()} intro={m.workflows_intro()} />
      <Reiterleiste
        pfad="/workflows"
        bereiche={TABS}
        aktiv={tab}
        vorgabe="workflows"
        namen={TAB_LABEL}
        label={m.workflows_tabs_label()}
      />
      <div role="tabpanel" aria-label={TAB_LABEL[tab]()} className="flex flex-col gap-6">
        {tab === "workflows" ? <WorkflowsTab /> : <Rules />}
      </div>
    </div>
  );
}

/**
 * Workflows: „+ Neuer Workflow“ als Hauptaktion oben (nur wer schreiben darf), das Formular darunter, dann die Liste in
 * Reihenfolge und die letzten Läufe. Ohne Workflows steht statt der Liste ein leerer Zustand mit dem Knopf in der Mitte
 */
function WorkflowsTab() {
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const liste = useQuery({ queryKey: workflowKeys.workflows, queryFn: api.workflows });
  const [neu, setNeu] = useState(false);
  const schreiben = canWrite(ich.data?.role);
  const leer = liste.data?.length === 0;
  return (
    <>
      {schreiben && !neu && !leer && (
        <div className="self-end">
          <NeuKnopf onClick={() => setNeu(true)} />
        </div>
      )}
      {neu && (
        <section aria-labelledby="workflows-neu" className={abschnitt}>
          <h2 id="workflows-neu" className="m-0 font-semibold text-lg">
            {m.workflows_new()}
          </h2>
          <WorkflowForm onFertig={() => setNeu(false)} onAbbrechen={() => setNeu(false)} />
        </section>
      )}
      {leer && !neu ? (
        <EmptyState title={m.workflows_none()} text={m.workflows_empty_text()} bereich="/workflows">
          {schreiben && (
            <div className="mt-2">
              <NeuKnopf onClick={() => setNeu(true)} />
            </div>
          )}
        </EmptyState>
      ) : (
        !leer && (
          <section aria-labelledby="workflows-liste" className={abschnitt}>
            <h2 id="workflows-liste" className="m-0 font-semibold text-lg">
              {m.workflows_list()}
            </h2>
            <WorkflowList />
          </section>
        )
      )}
      <section aria-labelledby="workflows-laeufe" className={abschnitt}>
        <h2 id="workflows-laeufe" className="m-0 font-semibold text-lg">
          {m.workflows_runs()}
        </h2>
        <WorkflowRuns />
      </section>
    </>
  );
}
