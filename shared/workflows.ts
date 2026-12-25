import { MAILBOX_KINDS } from "./mailbox-kinds.ts";
import { type Condition, conditionMatches, type MailAttributes } from "./rules.ts";

/*
 * Workflows (docs/workflows.md): Auslöser → Bedingungen → Aktionen. Hier steht, wann ein Workflow auf ein Dokument
 * zutrifft, ohne Datenbank; ausgeführt wird im Worker (server/workflows/). Absender, Domain, Betreff und Anhangtyp
 * prüft dieselbe Logik wie bei den Regeln (shared/rules.ts). Alle gesetzten Bedingungen müssen zutreffen; ein
 * Workflow ohne Bedingung trifft jedes Dokument seines Auslösers.
 */

export const WORKFLOW_TRIGGERS = ["eingang", "eingeordnet"] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

export const WORKFLOW_SOURCES = ["upload", "mail", "ordner", "api", "abgeleitet", "import"] as const;

export interface WorkflowConditions extends Condition {
  /** Eine der Quellen des Dokuments */
  quellen?: (typeof WORKFLOW_SOURCES)[number][];
  dateinameEnthaelt?: string;
  /** Teil des gelesenen Texts (PDF, Office, Texterkennung) oder des Texts einer Mail; wartet, bis er gelesen ist */
  textEnthaelt?: string;
  /** Typ der Datei genau (application/pdf) oder mit Stern (image/*) */
  mimeTyp?: string;
  /** Das Dokument hat jeden dieser Tags (IDs) */
  tags?: string[];
  /** ID eines Dokumenttyps oder „ohne“ */
  dokumenttyp?: string;
  /** ID eines Korrespondenten oder „ohne“ */
  korrespondent?: string;
  /** Name des Postfachs, aus dem eine Mail (oder die Mail eines Anhangs) kam */
  postfach?: string;
  /** Unterordner im Eingangsordner, auch tiefer liegende („Steuer“ trifft „Steuer/2026“) */
  unterordner?: string;
}

export interface DocumentAttributes {
  quelle: string;
  dateiname: string | null;
  mimeType: string;
  /** Kopf der Mail, bei einem Anhang der seiner Mail; null ohne Mail */
  mail: { absender: string | null; betreff: string; anhangTypen: string[] } | null;
  /** Gelesener Text; null, wenn keine Bedingung ihn braucht */
  text: string | null;
  tags: string[];
  dokumenttyp: string | null;
  /** ID des Korrespondenten aus der Liste */
  korrespondent?: string | null;
  /** Akteur der Aufnahme im Audit-Log, etwa system:imap:Büro oder system:ordner:Steuer/2026 */
  herkunft: string | null;
}

const lower = (t: string | null | undefined) => (t ?? "").toLowerCase();
const contains = (haystack: string | null | undefined, needle: string) =>
  lower(haystack).includes(needle.toLowerCase());

/** Ob ein Workflow mit diesen Bedingungen den Text des Dokuments braucht (dann wartet er, bis er gelesen ist) */
export const needsText = (b: WorkflowConditions) => !!b.textEnthaelt?.trim();

function mimeMatches(pattern: string, mimeType: string): boolean {
  const m = pattern.trim().toLowerCase();
  return m.endsWith("/*") ? mimeType.toLowerCase().startsWith(m.slice(0, -1)) : mimeType.toLowerCase() === m;
}

const MAILBOX_ORIGIN = new RegExp(`^system:(?:${MAILBOX_KINDS.join("|")}):(.*)$`);
/** Postfach aus der Herkunft: system:<Art>:<Name>, etwa system:imap:Büro */
const mailboxFrom = (origin: string | null) => MAILBOX_ORIGIN.exec(origin ?? "")?.[1] ?? null;
/** Unterordner aus der Herkunft: system:ordner:<Pfad>; im Eingangsordner selbst leer */
const subfolderFrom = (origin: string | null) =>
  origin === "system:ordner" ? "" : (/^system:ordner:(.*)$/.exec(origin ?? "")?.[1] ?? null);

/** Ob alle gesetzten Bedingungen auf das Dokument zutreffen */
export function conditionsMet(b: WorkflowConditions, m: DocumentAttributes): boolean {
  if (b.quellen?.length && !b.quellen.includes(m.quelle as (typeof WORKFLOW_SOURCES)[number])) return false;
  if (b.dateinameEnthaelt && !contains(m.dateiname, b.dateinameEnthaelt)) return false;
  if (b.textEnthaelt && !contains(m.text, b.textEnthaelt)) return false;
  if (b.mimeTyp && !mimeMatches(b.mimeTyp, m.mimeType)) return false;
  if (b.tags?.length && !b.tags.every((t) => m.tags.includes(t))) return false;
  if (b.dokumenttyp === "ohne" ? m.dokumenttyp !== null : b.dokumenttyp && m.dokumenttyp !== b.dokumenttyp)
    return false;
  const correspondent = m.korrespondent ?? null;
  if (b.korrespondent === "ohne" ? correspondent !== null : b.korrespondent && correspondent !== b.korrespondent)
    return false;
  if (b.postfach && lower(mailboxFrom(m.herkunft)) !== lower(b.postfach.trim())) return false;
  if (b.unterordner) {
    const target = lower(b.unterordner.trim().replace(/^\/+|\/+$/g, ""));
    const path = subfolderFrom(m.herkunft);
    if (path === null || (lower(path) !== target && !lower(path).startsWith(`${target}/`))) return false;
  }
  // Absender, Domain, Betreff und Anhangtyp wie bei den Regeln: ohne Mail ist der Dateiname der Betreff
  const rule: Condition = {
    absender: b.absender,
    domain: b.domain,
    betreffEnthaelt: b.betreffEnthaelt,
    anhangTyp: b.anhangTyp,
  };
  if (Object.values(rule).some(Boolean)) {
    const attributes: MailAttributes = {
      absender: m.mail?.absender ?? null,
      betreff: m.mail?.betreff ?? m.dateiname ?? "",
      anhangTypen: m.mail ? m.mail.anhangTypen : [m.mimeType],
    };
    if (!conditionMatches(rule, attributes)) return false;
  }
  return true;
}
