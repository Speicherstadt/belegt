import { and, eq, sql } from "drizzle-orm";
import type { Forwarding } from "../../shared/api/workflows.ts";
import { entschluesseln as decrypt } from "../crypto.ts";
import { mitAkteur as withActor } from "../db/akteur.ts";
import { weitergaben as forwardingRecords, workflowGeheimnisse as workflowSecrets, workflows } from "../db/schema.ts";
import type { Umgebung as DocumentEnvironment } from "../dokumente/dokumente.ts";
import type { Aktion as WorkflowAction } from "../workflows/workflows.ts";

/*
 * Workflow-Aktion „Original an Adresse senden“ (docs/workflows.md#original-an-adresse-senden): Der Workflow merkt die
 * Weitergabe vor (server/workflows/ausfuehren.ts), der Worker sendet das Original als multipart/form-data mit
 * Wiederholung. Erfolg ist eine Antwort 2xx; einer Weiterleitung folgt er nicht (wie die Webhooks,
 * server/webhooks/webhooks.ts: nur http und https, redirect manual, Zeitlimit), damit eine Antwort des Empfängers das
 * Original nicht an eine andere Adresse lenkt. Je Dokument und Aktion höchstens ein erfolgreicher Versand: eine Zeile in
 * weitergaben, die Postgres nach dem Erfolg festhält. Der Wert der Kopfzeile steht nie in Log, Audit-Log oder Fehler.
 */

type SendAction = Extract<WorkflowAction, { art: "senden" }>;
export type FetchRequest = (url: string, init: RequestInit) => Promise<Response>;

export const FORWARDING_ACTOR = "system:weitergabe";

/** Minuten bis zum nächsten Versuch nach dem n-ten Fehlschlag; danach gibt Belegt auf (zusammen etwa zwei Tage) */
export const RETRY_DELAYS_MINUTES = [1, 5, 15, 60, 180, 360, 720, 1440];

/**
 * Ob ein erneuter Versuch etwas ändern kann: ohne Antwort, bei Zeitüberschreitung, „zu früh“, zu vielen Anfragen und
 * Fehlern des Empfängers ja; eine Weiterleitung oder eine Ablehnung der Anfrage (4xx) bleibt, wie sie ist
 */
export const isRetryableStatus = (status: number | null) =>
  status === null || status === 408 || status === 425 || status === 429 || status >= 500;

/** Was ein Platzhalter einsetzen kann */
export interface DocumentMetadata {
  id: string;
  asn: number;
  filename: string | null;
  title: string | null;
  /** Tag der Entstehung aus der Einordnung, sonst der des Eingangs (JJJJ-MM-TT) */
  documentDate: string;
  receivedDate: string;
  retentionKind: string | null;
  correspondent: string | null;
  documentType: string | null;
  url: string;
}

/** {titel}, {asn}, {datum} … durch die Angaben des Dokuments ersetzen; Unbekanntes bleibt stehen */
export function replacePlaceholders(text: string, metadata: DocumentMetadata): string {
  const values: Record<string, string> = {
    id: metadata.id,
    asn: String(metadata.asn),
    dateiname: metadata.filename ?? "",
    titel: metadata.title ?? metadata.filename ?? "",
    datum: metadata.documentDate,
    eingang: metadata.receivedDate,
    art: metadata.retentionKind ?? "",
    korrespondent: metadata.correspondent ?? "",
    dokumenttyp: metadata.documentType ?? "",
    url: metadata.url,
  };
  return text.replace(/\{([a-z]+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);
}

async function loadDocumentMetadata(db: DocumentEnvironment["db"], documentId: string, baseUrl: string) {
  const [row] = await db.execute<{
    id: string;
    sha256: string;
    asn: string;
    dateiname: string | null;
    titel: string | null;
    entstanden: string | null;
    eingang: string;
    art: string | null;
    korrespondent: string | null;
    dokumenttyp: string | null;
    geloescht: boolean;
  }>(sql`
    select d.id, d.sha256, a.nummer as asn, d.dateiname, e.titel, e.entstanden::text as entstanden, e.art,
           (d.eingegangen_am at time zone 'Europe/Berlin')::date::text as eingang,
           (select k.name from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
             where dk.dokument_id = d.id) as korrespondent,
           (select ty.name from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
             where dd.dokument_id = d.id) as dokumenttyp,
           exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null) as geloescht
      from dokumente d join archivnummern a on a.dokument_id = d.id
      left join lateral (select * from einordnungen x where x.dokument_id = d.id
                          order by x.erstellt_am desc, x.id desc limit 1) e on true
     where d.id = ${documentId}`);
  if (!row) return null;
  return {
    sha256: row.sha256,
    deleted: row.geloescht,
    metadata: {
      id: row.id,
      asn: Number(row.asn),
      filename: row.dateiname,
      title: row.titel,
      documentDate: row.entstanden ?? row.eingang,
      receivedDate: row.eingang,
      retentionKind: row.art,
      correspondent: row.korrespondent,
      documentType: row.dokumenttyp,
      url: new URL(`/dokumente/${row.id}`, baseUrl).href,
    } satisfies DocumentMetadata,
  };
}

/** Die Anfrage: das Original im Dateifeld, die festen Felder mit eingesetzten Platzhaltern, die Kopfzeile */
export function buildForwardingRequest(
  action: SendAction,
  bytes: Uint8Array,
  metadata: DocumentMetadata,
  headerValue: string | null,
): { url: string; init: RequestInit } {
  const form = new FormData();
  for (const field of action.felder) form.append(field.name, replacePlaceholders(field.wert, metadata));
  form.append(action.dateifeld, new File([new Uint8Array(bytes)], metadata.filename ?? `ASN-${metadata.asn}`));
  const headers: Record<string, string> = {};
  if (action.kopfzeile && headerValue) headers[action.kopfzeile.name] = headerValue;
  return { url: action.url, init: { method: "POST", body: form, headers, redirect: "manual" } };
}

/** Meldung eines Fehlers ohne Anfrage oder Kopfzeilen, gekürzt */
const errorMessage = (err: unknown) =>
  (err instanceof Error ? `${err.name === "TimeoutError" ? "Zeitüberschreitung: " : ""}${err.message}` : "Fehler")
    .split("\n")[0]!
    .slice(0, 300);

/**
 * Die nächste fällige Weitergabe holen und vormerken, damit ein zweiter Worker sie nicht zugleich sendet. Immer nur eine:
 * Die Vormerkung muss länger halten als das Senden selbst (Zeitlimit und Laden der Datei, dafür fünf Minuten mehr); für
 * einen ganzen Stapel liefe sie ab, während die letzte noch auf ihre Antwort wartet.
 */
async function claimNextForwarding(db: DocumentEnvironment["db"], timeoutMs: number) {
  return withActor(db, FORWARDING_ACTOR, async (tx) => {
    const [row] = await tx.execute<{
      id: string;
      workflow_id: string;
      position: number;
      dokument_id: string;
      versuche: number;
    }>(sql`
      select id, workflow_id, position, dokument_id, versuche from weitergaben
       where stand = 'offen' and naechster_versuch <= now()
       order by naechster_versuch, id limit 1 for update skip locked`);
    if (!row) return null;
    const seconds = Math.ceil(timeoutMs / 1000) + 300;
    await tx
      .update(forwardingRecords)
      .set({ naechsterVersuch: sql`now() + make_interval(secs => ${seconds})` })
      .where(eq(forwardingRecords.id, row.id));
    return row;
  });
}

async function updateForwarding(
  db: DocumentEnvironment["db"],
  id: string,
  values: Partial<typeof forwardingRecords.$inferInsert>,
) {
  await withActor(db, FORWARDING_ACTOR, (tx) =>
    tx.update(forwardingRecords).set(values).where(eq(forwardingRecords.id, id)),
  );
}

/** Der Wert der Kopfzeile einer Aktion, entschlüsselt; null ohne */
async function loadHeaderValue(db: DocumentEnvironment["db"], key: Buffer, workflowId: string, position: number) {
  const [secret] = await db
    .select({ ciphertext: workflowSecrets.ciphertext })
    .from(workflowSecrets)
    .where(and(eq(workflowSecrets.workflowId, workflowId), eq(workflowSecrets.position, position)));
  return secret ? decrypt(key, secret.ciphertext).toString() : null;
}

/**
 * Ein Lauf über die fälligen Weitergaben: senden, Ergebnis festhalten, bei einem vorübergehenden Fehler später wieder
 * (RETRY_DELAYS_MINUTES), sonst aufgeben. Gelöschte Dokumente und gelöschte Workflows entfallen.
 */
export async function sendPendingForwardings(
  { db, speicher: storage }: DocumentEnvironment,
  {
    key,
    baseUrl,
    fetchRequest = fetch,
    batchSize = 10,
    timeoutMs = 60_000,
  }: { key: Buffer; baseUrl: string; fetchRequest?: FetchRequest; batchSize?: number; timeoutMs?: number },
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < batchSize; i++) {
    const forwarding = await claimNextForwarding(db, timeoutMs);
    if (!forwarding) break;
    const [workflow] = await db.select().from(workflows).where(eq(workflows.id, forwarding.workflow_id));
    const action = (workflow?.aktionen as WorkflowAction[] | undefined)?.[forwarding.position];
    const document = await loadDocumentMetadata(db, forwarding.dokument_id, baseUrl);
    if (!workflow || action?.art !== "senden" || !document || document.deleted) {
      await updateForwarding(db, forwarding.id, {
        stand: "entfallen",
        fehler: !document || document.deleted ? "Dokument gelöscht" : "Workflow gelöscht",
      });
      continue;
    }
    const attempts = forwarding.versuche + 1;
    let status: number | null = null;
    let text: string | null = null;
    try {
      const bytes = new Uint8Array(await storage.laden(document.sha256));
      const headerValue = await loadHeaderValue(db, key, workflow.id, forwarding.position);
      const { url, init } = buildForwardingRequest(action, bytes, document.metadata, headerValue);
      const res = await fetchRequest(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      status = res.status;
      await res.body?.cancel().catch(() => {});
      if (res.ok) {
        await updateForwarding(db, forwarding.id, {
          stand: "gesendet",
          versuche: attempts,
          letzterVersuch: new Date(),
          httpStatus: status,
          fehler: null,
          gesendetAm: new Date(),
        });
        sent++;
        continue;
      }
      text = status >= 300 && status < 400 ? `Weiterleitung (${status}), nicht gefolgt` : `Antwort ${status}`;
    } catch (err) {
      text = errorMessage(err);
    }
    failed++;
    const retry = isRetryableStatus(status) && attempts <= RETRY_DELAYS_MINUTES.length;
    await updateForwarding(db, forwarding.id, {
      stand: retry ? "offen" : "fehlgeschlagen",
      versuche: attempts,
      letzterVersuch: new Date(),
      httpStatus: status,
      fehler: text,
      ...(retry ? { naechsterVersuch: new Date(Date.now() + RETRY_DELAYS_MINUTES[attempts - 1]! * 60_000) } : {}),
    });
  }
  return { sent, failed };
}

/** Die Weitergaben eines Dokuments, älteste zuerst */
export async function listForwardings(db: DocumentEnvironment["db"], documentId: string): Promise<Forwarding[]> {
  const rows = await db
    .select({ forwarding: forwardingRecords, actions: workflows.aktionen })
    .from(forwardingRecords)
    .leftJoin(workflows, eq(workflows.id, forwardingRecords.workflowId))
    .where(eq(forwardingRecords.dokumentId, documentId))
    .orderBy(forwardingRecords.erstelltAm, forwardingRecords.id);
  return rows.map(({ forwarding, actions }) => {
    const action = (actions as WorkflowAction[] | null)?.[forwarding.position];
    return {
      id: forwarding.id,
      workflowName: forwarding.workflowName,
      ziel: action?.art === "senden" ? new URL(action.url).host : null,
      stand: forwarding.stand as Forwarding["stand"],
      versuche: forwarding.versuche,
      letzterVersuch: forwarding.letzterVersuch?.toISOString() ?? null,
      naechsterVersuch: forwarding.stand === "offen" ? forwarding.naechsterVersuch.toISOString() : null,
      httpStatus: forwarding.httpStatus,
      fehler: forwarding.fehler,
      gesendetAm: forwarding.gesendetAm?.toISOString() ?? null,
    };
  });
}
