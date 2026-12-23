import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Workflow as SharedWorkflow, WorkflowAction, WorkflowRun } from "../../shared/api/workflows.ts";
import { WORKFLOW_SOURCES, WORKFLOW_TRIGGERS, type WorkflowConditions } from "../../shared/workflows.ts";
import { verschluesseln } from "../crypto.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { workflowGeheimnisse, workflows } from "../db/schema.ts";
import { ARTEN } from "../einordnung/einordnung.ts";
import { konflikt } from "../ordnung/ordnung.ts";
import { aenderungPruefen } from "../ordnung/zuordnung.ts";

/*
 * Workflows anlegen, schalten, ordnen und löschen (docs/workflows.md). Nur der Inhaber; jede Änderung im Audit-Log.
 * Ausgeführt werden sie im Worker (execute.ts). Regeln schlagen vor, Workflows handeln: Eine Einordnung als Aktion
 * gibt es nur, wenn der Inhaber sie ausdrücklich wählt (ausdruecklich: true, Postgres prüft es mit).
 */

const Id = z.uuid();
const Text = (max: number) => z.string().trim().min(1).max(max);
const DateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const WorkflowConditionsSchema = z
  .object({
    quellen: z.array(z.enum(WORKFLOW_SOURCES)).max(6).optional(),
    dateinameEnthaelt: Text(200).optional(),
    betreffEnthaelt: Text(200).optional(),
    absender: Text(320).optional(),
    domain: Text(253).optional(),
    anhangTyp: Text(100).optional(),
    textEnthaelt: Text(200).optional(),
    mimeTyp: z
      .string()
      .trim()
      .regex(/^[a-z0-9.+-]+\/([a-z0-9.+-]+|\*)$/i)
      .optional(),
    tags: z.array(Id).min(1).max(20).optional(),
    dokumenttyp: z.union([Id, z.literal("ohne")]).optional(),
    korrespondent: z.union([Id, z.literal("ohne")]).optional(),
    postfach: Text(200).optional(),
    unterordner: Text(500).optional(),
  })
  .strict() satisfies z.ZodType<WorkflowConditions>;

/** Kopfzeilen, die der Versand selbst setzt oder die die Verbindung betreffen; die Anmeldung braucht keine davon */
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "expect",
  "te",
  "trailer",
  "keep-alive",
  "proxy-authorization",
  "cookie",
]);

/**
 * „Original an Adresse senden“ (server/weitergabe/): multipart/form-data an url, das Original im Feld dateifeld, dazu
 * feste Felder mit Platzhaltern und eine Kopfzeile für die Anmeldung. Der Wert der Kopfzeile kommt nur beim Anlegen
 * herein; gespeichert ist er verschlüsselt in workflow_geheimnisse, in aktionen steht nur gesetzt: true.
 */
export const ForwardActionInput = z
  .object({
    art: z.literal("senden"),
    // Zugangsdaten gehören in die Kopfzeile, nicht in die Adresse: die steht im Klartext in aktionen und im Audit-Log
    url: z
      .url({ protocol: /^https?$/ })
      .max(2000)
      .refine((u) => !new URL(u).username && !new URL(u).password, "Zugangsdaten nicht in die Adresse"),
    dateifeld: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_.[\]-]{1,100}$/),
    kopfzeile: z
      .object({
        name: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9-]{1,100}$/)
          .refine((n) => !FORBIDDEN_HEADERS.has(n.toLowerCase()), "Diese Kopfzeile setzt Belegt selbst"),
        /**
         * Nur beim Anlegen; danach nie mehr in einer Antwort. Ohne Steuerzeichen außer Tab (field-value, RFC 9110
         * Abschnitt 5.5): CR und LF schleusten Kopfzeilen ein, und fetch lehnte den Wert bei jedem Versuch ab
         */
        wert: z
          .string()
          .min(1)
          .max(4000)
          // biome-ignore lint/suspicious/noControlCharactersInRegex: gerade Steuerzeichen sind verboten
          .regex(/^[^\u0000-\u0008\u000a-\u001f\u007f]+$/, "Keine Zeilenumbrüche oder Steuerzeichen")
          .optional(),
        gesetzt: z.literal(true).optional(),
      })
      .optional(),
    felder: z
      .array(
        z.object({
          name: z
            .string()
            .trim()
            .regex(/^[A-Za-z0-9_.[\]-]{1,100}$/),
          wert: z.string().max(2000),
        }),
      )
      .max(20)
      .default([]),
  })
  .refine((a) => !a.kopfzeile || !!a.kopfzeile.wert, { message: "Die Kopfzeile braucht einen Wert" });

export const WorkflowActionInput = z.discriminatedUnion("art", [
  z.object({ art: z.literal("tagsHinzu"), tags: z.array(Id).min(1).max(50) }),
  z.object({ art: z.literal("tagsWeg"), tags: z.array(Id).min(1).max(50) }),
  z.object({ art: z.literal("dokumenttyp"), dokumenttyp: Id }),
  z.object({ art: z.literal("korrespondent"), korrespondent: Id }),
  z.object({ art: z.literal("feld"), feldId: Id, wert: z.unknown() }),
  z
    .object({
      art: z.literal("einordnen"),
      /** Art der Aufbewahrung; bestimmt die Frist */
      als: z.enum(ARTEN),
      /** Tag der Entstehung: der des Eingangs oder das Datum einer erkannten E-Rechnung (sonst Eingang) */
      entstanden: z.enum(["eingang", "erechnung"]),
      freiwilligBis: DateInput.optional(),
      titel: z.string().trim().max(300).optional(),
      korrespondent: z.string().trim().max(300).optional(),
      /** Der Inhaber hat ausdrücklich gewählt, dass dieser Workflow ohne Bestätigung einordnet */
      ausdruecklich: z.literal(true),
    })
    .refine((a) => a.als !== "freiwillig" || !!a.freiwilligBis, { message: "freiwillig braucht freiwilligBis" }),
  z.object({ art: z.literal("webhook") }),
  z.object({ art: z.literal("notiz"), text: Text(5000) }),
  ForwardActionInput,
]) satisfies z.ZodType<WorkflowAction>;
export type WorkflowActionInput = z.infer<typeof WorkflowActionInput>;

export const WorkflowInput = z.object({
  name: Text(100),
  ausloeser: z.enum(WORKFLOW_TRIGGERS),
  bedingungen: WorkflowConditionsSchema.default({}),
  aktionen: z.array(WorkflowActionInput).min(1).max(20),
  anhalten: z.boolean().default(false),
});

export const WorkflowOrderInput = z.object({ ids: z.array(Id).min(1).max(200) });

export type Workflow = SharedWorkflow;

/** Tags, Dokumenttyp, Korrespondent und Felder der Aktionen gibt es, Feldwerte passen; sonst ein Konflikt */
async function validateActions(db: Datenbank, actions: WorkflowActionInput[]) {
  await db.transaction(async (tx) => {
    for (const a of actions) {
      if (a.art === "tagsHinzu") await aenderungPruefen(tx, { tagsHinzu: a.tags, tagsWeg: [], felder: [] });
      if (a.art === "tagsWeg") await aenderungPruefen(tx, { tagsHinzu: [], tagsWeg: a.tags, felder: [] });
      if (a.art === "dokumenttyp")
        await aenderungPruefen(tx, { tagsHinzu: [], tagsWeg: [], felder: [], dokumenttyp: a.dokumenttyp });
      if (a.art === "korrespondent")
        await aenderungPruefen(tx, { tagsHinzu: [], tagsWeg: [], felder: [], korrespondent: a.korrespondent });
      if (a.art === "feld") {
        if (a.wert === null || a.wert === undefined || a.wert === "") throw konflikt("Feldwert fehlt");
        await aenderungPruefen(tx, { tagsHinzu: [], tagsWeg: [], felder: [{ feldId: a.feldId, wert: a.wert }] });
      }
    }
  });
}

export async function listWorkflows(db: Datenbank): Promise<Workflow[]> {
  return (await db
    .select()
    .from(workflows)
    .orderBy(asc(workflows.reihenfolge), asc(workflows.erstelltAm), asc(workflows.id))) as Workflow[];
}

/** Fehler, den die Route als 503 meldet: ohne BELEGT_SCHLUESSEL lässt sich der Wert einer Kopfzeile nicht speichern */
export const missingEncryptionKey = () =>
  Object.assign(new Error("BELEGT_SCHLUESSEL fehlt"), { missingEncryptionKey: true });

/**
 * Legt einen Workflow an, am Ende der Reihenfolge; wirft einen Konflikt bei unbekanntem Tag, Typ oder Feld. Werte von
 * Kopfzeilen (Aktion senden) gehen verschlüsselt nach workflow_geheimnisse, in aktionen bleibt nur ihr Name.
 */
export async function createWorkflow(
  db: Datenbank,
  input: z.infer<typeof WorkflowInput>,
  actor: string,
  encryptionKey?: Buffer,
) {
  await validateActions(db, input.aktionen);
  const secrets = input.aktionen.flatMap((a, position) =>
    a.art === "senden" && a.kopfzeile?.wert ? [{ position, value: a.kopfzeile.wert }] : [],
  );
  if (secrets.length && !encryptionKey) throw missingEncryptionKey();
  const actions = input.aktionen.map((a) =>
    a.art === "senden" && a.kopfzeile
      ? { ...a, kopfzeile: { name: a.kopfzeile.name, ...(a.kopfzeile.wert ? { gesetzt: true as const } : {}) } }
      : a,
  );
  const [created] = await mitAkteur(db, actor, async (tx) => {
    const [last] = await tx.execute<{ n: number | null }>(sql`select max(reihenfolge) as n from workflows`);
    const rows = await tx
      .insert(workflows)
      .values({ ...input, aktionen: actions, reihenfolge: (last?.n ?? -1) + 1 })
      .returning();
    for (const g of secrets)
      await tx.insert(workflowGeheimnisse).values({
        workflowId: rows[0]!.id,
        position: g.position,
        ciphertext: verschluesseln(encryptionKey!, Buffer.from(g.value)),
      });
    return rows;
  });
  return created as Workflow;
}

export async function setWorkflowEnabled(db: Datenbank, id: string, enabled: boolean, actor: string) {
  const [w] = await mitAkteur(db, actor, (tx) =>
    tx.update(workflows).set({ aktiv: enabled }).where(eq(workflows.id, id)).returning(),
  );
  return (w as Workflow | undefined) ?? null;
}

/** Löscht einen Workflow; seine Läufe bleiben im Protokoll */
export async function deleteWorkflow(db: Datenbank, id: string, actor: string) {
  const deleted = await mitAkteur(db, actor, (tx) =>
    tx.delete(workflows).where(eq(workflows.id, id)).returning({ id: workflows.id }),
  );
  return deleted.length > 0;
}

/** Reihenfolge nach ids; unbekannte IDs sind ein Fehler (false). Nur geänderte Plätze kommen ins Audit-Log */
export async function setWorkflowOrder(db: Datenbank, ids: string[], actor: string) {
  const unique = [...new Set(ids)];
  return mitAkteur(db, actor, async (tx) => {
    const existing = await tx
      .select({ id: workflows.id, reihenfolge: workflows.reihenfolge })
      .from(workflows)
      .where(inArray(workflows.id, unique));
    if (existing.length !== unique.length) return false;
    const previous = new Map(existing.map((w) => [w.id, w.reihenfolge]));
    for (const [position, id] of unique.entries())
      if (previous.get(id) !== position)
        await tx.update(workflows).set({ reihenfolge: position }).where(eq(workflows.id, id));
    return true;
  });
}

/** Die letzten Läufe, die etwas getan haben oder scheiterten (ohne „trifft nicht“ und „angehalten“), neueste zuerst */
export async function listWorkflowRuns(db: Datenbank, { limit = 50, includeAll = false } = {}): Promise<WorkflowRun[]> {
  const rows = await db.execute<{
    id: string;
    workflow_id: string;
    workflow_name: string;
    dokument_id: string;
    asn: string;
    dateiname: string | null;
    ausloeser: string;
    ergebnis: WorkflowRun["ergebnis"];
    aktionen: unknown;
    fehler: string | null;
    zeitpunkt: Date;
  }>(sql`
    select l.*, a.nummer as asn, d.dateiname
      from workflow_laeufe l
      join dokumente d on d.id = l.dokument_id
      join archivnummern a on a.dokument_id = d.id
     where ${includeAll} or l.ergebnis in ('ausgefuehrt', 'fehler')
     order by l.zeitpunkt desc, l.id desc
     limit ${limit}`);
  return [...rows].map((z) => ({
    id: z.id,
    workflowId: z.workflow_id,
    workflowName: z.workflow_name,
    dokumentId: z.dokument_id,
    asn: Number(z.asn),
    dateiname: z.dateiname,
    ausloeser: z.ausloeser,
    ergebnis: z.ergebnis,
    aktionen: z.aktionen,
    fehler: z.fehler,
    zeitpunkt: new Date(z.zeitpunkt).toISOString(),
  }));
}

/** Aktive Workflows für die Verfahrensdokumentation, in ihrer Reihenfolge */
export async function listActiveWorkflows(db: Datenbank): Promise<Workflow[]> {
  return (await listWorkflows(db)).filter((w) => w.aktiv);
}
