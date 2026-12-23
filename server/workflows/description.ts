import { asc } from "drizzle-orm";
import type { WorkflowConditions } from "../../shared/workflows.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumenttypen, felder, korrespondenten, tags } from "../db/schema.ts";
import { listWorkflows, type Workflow, type WorkflowActionInput } from "./workflows.ts";

/*
 * Aktive Workflows in Worten für die Verfahrensdokumentation (GoBD Rz. 151 ff.: auch automatisierte Abläufe gehören
 * beschrieben): Auslöser, Bedingungen und Aktionen mit den heutigen Namen von Tags, Typen und Feldern. Deutsch, weil
 * die Verfahrensdokumentation für die deutsche Finanzverwaltung ist.
 */

const SOURCE_LABEL: Record<string, string> = {
  upload: "hochgeladen",
  mail: "Mail",
  ordner: "Eingangsordner",
  api: "Schnittstelle",
  abgeleitet: "abgeleitet",
  import: "Import",
};

const RETENTION_KIND_LABEL: Record<string, string> = {
  buecher: "Bücher",
  zoll: "Zoll",
  beleg: "Buchungsbeleg",
  geschaeftsbrief: "Geschäftsbrief",
  sonstige: "sonstige Unterlage",
  freiwillig: "freiwillig",
  frei: "frei",
};

type NameLookups = {
  tag: (id: string) => string;
  documentType: (id: string) => string;
  correspondent: (id: string) => string;
  field: (id: string) => string;
};

function describeConditions(b: WorkflowConditions, n: NameLookups): string {
  const parts = [
    b.quellen?.length ? `Quelle ${b.quellen.map((q) => SOURCE_LABEL[q] ?? q).join(" oder ")}` : "",
    b.dateinameEnthaelt ? `Dateiname enthält „${b.dateinameEnthaelt}“` : "",
    b.betreffEnthaelt ? `Betreff enthält „${b.betreffEnthaelt}“` : "",
    b.absender ? `Absender ${b.absender}` : "",
    b.domain ? `Domain ${b.domain}` : "",
    b.anhangTyp ? `Anhang vom Typ ${b.anhangTyp}` : "",
    b.textEnthaelt ? `Text enthält „${b.textEnthaelt}“` : "",
    b.mimeTyp ? `Dateityp ${b.mimeTyp}` : "",
    b.tags?.length ? `hat Tag ${b.tags.map(n.tag).join(", ")}` : "",
    b.dokumenttyp ? `Dokumenttyp ${b.dokumenttyp === "ohne" ? "keiner" : n.documentType(b.dokumenttyp)}` : "",
    b.korrespondent ? `Korrespondent ${b.korrespondent === "ohne" ? "keiner" : n.correspondent(b.korrespondent)}` : "",
    b.postfach ? `aus Postfach „${b.postfach}“` : "",
    b.unterordner ? `aus Unterordner „${b.unterordner}“` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "jedes Dokument";
}

function describeAction(a: WorkflowActionInput, n: NameLookups): string {
  switch (a.art) {
    case "tagsHinzu":
      return `Tag ${a.tags.map(n.tag).join(", ")} hinzufügen`;
    case "tagsWeg":
      return `Tag ${a.tags.map(n.tag).join(", ")} entfernen`;
    case "dokumenttyp":
      return `Dokumenttyp „${n.documentType(a.dokumenttyp)}“ setzen`;
    case "korrespondent":
      return `Korrespondent „${n.correspondent(a.korrespondent)}“ setzen`;
    case "feld":
      return `Feld „${n.field(a.feldId)}“ setzen`;
    case "einordnen":
      return `ohne Bestätigung einordnen als ${RETENTION_KIND_LABEL[a.als] ?? a.als} (Entstehung: ${a.entstanden === "erechnung" ? "Datum der E-Rechnung, sonst Eingang" : "Tag des Eingangs"})`;
    case "webhook":
      return "Webhook-Ereignis dokument.workflow";
    case "notiz":
      return "Notiz anlegen";
    case "senden":
      return `Original an ${new URL(a.url).origin}${new URL(a.url).pathname} senden (Feld „${a.dateifeld}“${a.kopfzeile ? `, Anmeldung über die Kopfzeile ${a.kopfzeile.name}` : ""})`;
  }
}

/** Ein Satz je aktivem Workflow, in der Reihenfolge der Ausführung */
export async function describeWorkflows(
  db: Datenbank,
): Promise<{ descriptions: string[]; classifyDocuments: boolean }> {
  const activeWorkflows = (await listWorkflows(db)).filter((w: Workflow) => w.aktiv);
  if (!activeWorkflows.length) return { descriptions: [], classifyDocuments: false };
  const [t, ty, k, f] = await Promise.all([
    db.select({ id: tags.id, name: tags.name }).from(tags).orderBy(asc(tags.name)),
    db.select({ id: dokumenttypen.id, name: dokumenttypen.name }).from(dokumenttypen),
    db.select({ id: korrespondenten.id, name: korrespondenten.name }).from(korrespondenten),
    db.select({ id: felder.id, name: felder.name }).from(felder),
  ]);
  const name = (list: { id: string; name: string }[]) => (id: string) =>
    list.find((x) => x.id === id)?.name ?? "(gelöscht)";
  const n: NameLookups = { tag: name(t), documentType: name(ty), correspondent: name(k), field: name(f) };
  return {
    descriptions: activeWorkflows.map(
      (w) =>
        `Workflow „${w.name}“: wenn ein Dokument ${w.ausloeser === "eingang" ? "aufgenommen" : "eingeordnet"} wird und ${describeConditions(w.bedingungen, n)}, dann ${w.aktionen.map((a) => describeAction(a, n)).join("; ")}${w.anhalten ? "; die folgenden Workflows laufen dann nicht" : ""}`,
    ),
    classifyDocuments: activeWorkflows.some((w) => w.aktionen.some((a) => a.art === "einordnen")),
  };
}
