import { sql } from "drizzle-orm";
import { conditionsMet, type DocumentAttributes, needsText, type WorkflowTrigger } from "../../shared/workflows.ts";
import { classifyInTransaction, currentClassification } from "../classification/classification.ts";
import { READABLE_MIME_TYPES } from "../content/content.ts";
import { isOcrAvailable } from "../content/ocr.ts";
import { lockAuditLog, type Transaction, withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { mailBody } from "../db/mail-body.ts";
import { forwardingsTable, notesTable, webhookEventsTable, workflowRunsTable } from "../db/schema.ts";
import { loadDocumentMail } from "../mail/mail-import.ts";
import { applyOrganizationChange } from "../organization/assignments.ts";
import { listWorkflows, type Workflow, type WorkflowActionInput } from "./workflows.ts";

/*
 * Führt Workflows im Worker aus (docs/workflows.md). Auslöser sind die Ereignisse, die Postgres für Webhooks schreibt
 * (dokument.aufgenommen → eingang, dokument.eingeordnet → eingeordnet), ab dem Anlegen des Workflows. Je Workflow und
 * Dokument läuft er genau einmal: das Ergebnis steht in workflow_laeufe (nur anhängen, eindeutig je Paar), ein zweiter
 * Lauf findet nichts mehr. Die Aktionen eines Workflows und sein Lauf sind eine Transaktion mit dem Akteur
 * workflow:<Name>; scheitert eine Aktion, ist nichts davon geschehen und der Fehler steht im Lauf. Gelöschte Dokumente
 * bearbeitet kein Workflow.
 */

const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const textArray = (values: string[]) =>
  sql`array[${sql.join(
    values.map((w) => sql`${w}`),
    sql`, `,
  )}]::text[]`;
const isDeleted = sql`exists (select 1 from loeschungen l where l.dokument_id = e.dokument_id and l.bestaetigt_am is not null)`;

interface WorkflowEvent {
  id: number;
  documentId: string;
  trigger: WorkflowTrigger;
  occurredAt: Date;
}

/** Ereignisse, für die noch mindestens ein aktiver Workflow aussteht, älteste zuerst */
async function loadPendingEvents(db: Database, batchSize: number): Promise<WorkflowEvent[]> {
  const rows = await db.execute<{ id: string; dokument_id: string; art: string; zeitpunkt: Date }>(sql`
    select e.id, e.dokument_id, e.art, e.zeitpunkt from webhook_ereignisse e
     where e.art in ('dokument.aufgenommen', 'dokument.eingeordnet')
       and not ${isDeleted}
       and exists (select 1 from workflows w
                    where w.aktiv and w.erstellt_am <= e.zeitpunkt
                      and w.ausloeser = case e.art when 'dokument.aufgenommen' then 'eingang' else 'eingeordnet' end
                      and not exists (select 1 from workflow_laeufe l
                                       where l.workflow_id = w.id and l.dokument_id = e.dokument_id))
     order by e.id limit ${batchSize}`);
  return [...rows].map((z) => ({
    id: Number(z.id),
    documentId: z.dokument_id,
    trigger: z.art === "dokument.aufgenommen" ? "eingang" : "eingeordnet",
    occurredAt: new Date(z.zeitpunkt),
  }));
}

/** Ob der Text eines Dokuments gelesen ist oder es keinen gibt, den der Worker liest */
async function isTextReady(db: Database, documentId: string, ocr: boolean): Promise<boolean> {
  const [z] = await db.execute<{ bereit: boolean }>(sql`
    select not (d.mime_type = any(${textArray(READABLE_MIME_TYPES)}) or (${ocr} and d.mime_type = any(${textArray(IMAGE_MIME_TYPES)})))
           or exists (select 1 from inhalte i where i.dokument_id = d.id) as bereit
      from dokumente d where d.id = ${documentId}`);
  return z?.bereit ?? false;
}

/** Was die Bedingungen prüfen; den Text nur, wenn eine ihn braucht */
async function loadDocumentAttributes(
  db: Database | Transaction,
  documentId: string,
  includeText: boolean,
): Promise<DocumentAttributes | null> {
  const [d] = await db.execute<{
    quelle: string;
    dateiname: string | null;
    mime_type: string;
    tags: string[];
    dokumenttyp: string | null;
    korrespondent: string | null;
    herkunft: string | null;
    text: string | null;
  }>(sql`
    select d.quelle, d.dateiname, d.mime_type,
           array(select dt.tag_id::text from dokument_tags dt where dt.dokument_id = d.id) as tags,
           (select dd.dokumenttyp_id::text from dokument_dokumenttypen dd where dd.dokument_id = d.id) as dokumenttyp,
           (select dk.korrespondent_id::text from dokument_korrespondenten dk where dk.dokument_id = d.id) as korrespondent,
           (select a.actor from audit_log a where a.table_name = 'dokumente' and a.row_id = d.id::text
               and a.action = 'INSERT' order by a.seq limit 1) as herkunft,
           case when ${includeText} then concat_ws(' ', (select i.text from inhalte i where i.dokument_id = d.id),
                                                 ${mailBody(sql`d.id`)}) end as text
      from dokumente d where d.id = ${documentId}`);
  if (!d) return null;
  const mail = await loadDocumentMail(db as Database, documentId);
  return {
    quelle: d.quelle,
    dateiname: d.dateiname,
    mimeType: d.mime_type,
    mail: mail
      ? { absender: mail.von, betreff: mail.betreff, anhangTypen: mail.anhaenge.map((a) => a.mimeType) }
      : null,
    text: d.text,
    tags: d.tags,
    dokumenttyp: d.dokumenttyp,
    korrespondent: d.korrespondent,
    herkunft: d.herkunft,
  };
}

/** Tag der Entstehung für eine Einordnung durch einen Workflow: Eingang oder Datum der E-Rechnung */
async function documentDate(tx: Transaction, documentId: string, source: "eingang" | "erechnung"): Promise<string> {
  const [z] = await tx.execute<{ eingang: string; rechnung: string | null }>(sql`
    select (d.eingegangen_am at time zone 'Europe/Berlin')::date::text as eingang,
           (select i.erechnung ->> 'datum' from inhalte i where i.dokument_id = d.id) as rechnung
      from dokumente d where d.id = ${documentId}`);
  const invoiceDate = z?.rechnung;
  return source === "erechnung" && invoiceDate && /^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) ? invoiceDate : z!.eingang;
}

const emptyOrganizationChange = { tagsHinzu: [], tagsWeg: [], felder: [] };

/** Eine Aktion in der Transaktion des Workflows; gibt zurück, was geschah (für das Protokoll) */
async function executeAction(
  tx: Transaction,
  w: Workflow,
  documentId: string,
  a: WorkflowActionInput,
  position: number,
): Promise<Record<string, unknown>> {
  switch (a.art) {
    case "tagsHinzu":
      await applyOrganizationChange(tx, documentId, { ...emptyOrganizationChange, tagsHinzu: a.tags });
      return { art: a.art, tags: a.tags };
    case "tagsWeg":
      await applyOrganizationChange(tx, documentId, { ...emptyOrganizationChange, tagsWeg: a.tags });
      return { art: a.art, tags: a.tags };
    case "dokumenttyp":
      await applyOrganizationChange(tx, documentId, { ...emptyOrganizationChange, dokumenttyp: a.dokumenttyp });
      return { art: a.art, dokumenttyp: a.dokumenttyp };
    case "korrespondent":
      await applyOrganizationChange(tx, documentId, { ...emptyOrganizationChange, korrespondent: a.korrespondent });
      return { art: a.art, korrespondent: a.korrespondent };
    case "feld":
      await applyOrganizationChange(tx, documentId, {
        ...emptyOrganizationChange,
        felder: [{ feldId: a.feldId, wert: a.wert }],
      });
      return { art: a.art, feldId: a.feldId };
    case "einordnen": {
      // Nur im Eingang: eine Einordnung durch einen Menschen ersetzt kein Workflow
      if (await currentClassification(tx, documentId)) return { art: a.art, uebersprungen: "schon eingeordnet" };
      const e = await classifyInTransaction(tx, documentId, {
        art: a.als,
        entstanden: await documentDate(tx, documentId, a.entstanden),
        freiwilligBis: a.freiwilligBis,
        titel: a.titel,
        korrespondent: a.korrespondent,
      });
      return { art: a.art, als: a.als, entstanden: e.entstanden, fristBis: e.fristBis };
    }
    case "webhook":
      await tx
        .insert(webhookEventsTable)
        .values({ art: "dokument.workflow", dokumentId: documentId, workflow: w.name });
      return { art: a.art };
    case "notiz":
      await tx.insert(notesTable).values({ dokumentId: documentId, text: a.text, erstelltVon: `workflow:${w.name}` });
      return { art: a.art };
    // Gesendet wird im Hintergrund mit Wiederholung (server/forwarding/); hier nur vorgemerkt, einmal je Aktion
    case "senden":
      await tx
        .insert(forwardingsTable)
        .values({ workflowId: w.id, workflowName: w.name, position, dokumentId: documentId })
        .onConflictDoNothing();
      return { art: a.art, ziel: new URL(a.url).host };
  }
}

/** Fehler als Text für das Protokoll: Meldungen der Trigger und eigene, nie SQL mit Parametern */
function errorMessage(err: unknown): string {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const source = e?.code ? e : e?.cause;
  if (source?.code === "23514") return (source.message ?? "Nicht erlaubt").slice(0, 500);
  if (err instanceof Error && !("code" in err) && !(err.cause as unknown)) return err.message.slice(0, 500);
  return "Nicht möglich";
}

type RunResult = "ausgefuehrt" | "trifft_nicht" | "angehalten" | "fehler";

/** Führt einen zutreffenden Workflow aus: Aktionen und Lauf in einer Transaktion, sonst der Fehler als Lauf */
async function executeWorkflow(db: Database, w: Workflow, e: WorkflowEvent): Promise<RunResult> {
  const run = { workflowId: w.id, workflowName: w.name, dokumentId: e.documentId, ausloeser: e.trigger };
  try {
    await withActor(db, `workflow:${w.name}`, async (tx) => {
      await lockAuditLog(tx);
      const actionsTaken = [];
      for (const [position, a] of w.aktionen.entries())
        actionsTaken.push(await executeAction(tx, w, e.documentId, a, position));
      await tx
        .insert(workflowRunsTable)
        .values({ ...run, ereignisId: e.id, ergebnis: "ausgefuehrt", aktionen: actionsTaken });
    });
    return "ausgefuehrt";
  } catch (err) {
    await recordRun(db, w, { ...run, ereignisId: e.id, ergebnis: "fehler", fehler: errorMessage(err) });
    return "fehler";
  }
}

async function recordRun(db: Database, w: Workflow, run: typeof workflowRunsTable.$inferInsert) {
  await withActor(db, `workflow:${w.name}`, (tx) => tx.insert(workflowRunsTable).values(run).onConflictDoNothing());
}

/**
 * Ein Lauf über die offenen Ereignisse. Je Ereignis gehen die ausstehenden Workflows seines Auslösers der Reihe nach
 * durch; trifft einer mit „anhalten“ zu, sind die folgenden „angehalten“. Braucht einer den Text und ist er noch nicht
 * gelesen, wartet das ganze Ereignis, damit Reihenfolge und Anhalten gelten.
 */
export async function runWorkflows(
  db: Database,
  { batchSize = 50, ocr = isOcrAvailable() }: { batchSize?: number; ocr?: boolean } = {},
): Promise<{ executed: number; failed: number; waiting: number }> {
  const counts = { executed: 0, failed: 0, waiting: 0 };
  const activeWorkflows = (await listWorkflows(db)).filter((w) => w.aktiv);
  if (!activeWorkflows.length) return counts;
  const processed = new Set<string>();
  for (const e of await loadPendingEvents(db, batchSize)) {
    const eventKey = `${e.documentId}:${e.trigger}`;
    if (processed.has(eventKey)) continue;
    processed.add(eventKey);
    const completedWorkflows = new Set(
      [
        ...(await db.execute<{ workflow_id: string }>(
          sql`select workflow_id from workflow_laeufe where dokument_id = ${e.documentId}`,
        )),
      ].map((z) => z.workflow_id),
    );
    const pendingWorkflows = activeWorkflows.filter(
      (w) => w.ausloeser === e.trigger && w.erstelltAm <= e.occurredAt && !completedWorkflows.has(w.id),
    );
    const includeText = pendingWorkflows.some((w) => needsText(w.bedingungen));
    if (includeText && !(await isTextReady(db, e.documentId, ocr))) {
      counts.waiting++;
      continue;
    }
    let stopped = false;
    for (const w of pendingWorkflows) {
      const run = { workflowId: w.id, workflowName: w.name, dokumentId: e.documentId, ausloeser: e.trigger };
      if (stopped) {
        await recordRun(db, w, { ...run, ereignisId: e.id, ergebnis: "angehalten" });
        continue;
      }
      // Je Workflow neu, denn ein früherer kann Tags oder den Dokumenttyp geändert haben
      const m = await loadDocumentAttributes(db, e.documentId, needsText(w.bedingungen));
      if (!m || !conditionsMet(w.bedingungen, m)) {
        await recordRun(db, w, { ...run, ereignisId: e.id, ergebnis: "trifft_nicht" });
        continue;
      }
      const result = await executeWorkflow(db, w, e);
      counts[result === "ausgefuehrt" ? "executed" : "failed"]++;
      if (w.anhalten) stopped = true;
    }
  }
  return counts;
}
