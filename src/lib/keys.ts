/**
 * Die Query-Keys von TanStack Query, je Bereich. Eine Invalidierung trifft jeden Key, der mit dem genannten beginnt:
 * `documentKeys.lists` alle Listen, `documentKeys.history(id)` nur den Verlauf eines Dokuments
 */
import type { ListGroup, SortOrder } from "../../shared/archive-view.ts";
import type { RetentionKind } from "../../shared/retention.ts";
import type { AccessQuery } from "./api-zugriffe.ts";

export const accessKeys = {
  accesses: ["zugaenge"] as const,
  tokens: ["tokens"] as const,
  me: ["ich"] as const,
  invitation: (token: string) => ["einladung", token] as const,
  /** Ob Zugriffe protokolliert werden und wie lange */
  accessLog: ["zugriffsprotokoll"] as const,
  /** Präfix aller Listen des Protokolls, nur zum Invalidieren */
  log: ["zugriffe"] as const,
  accessList: (query: AccessQuery) => ["zugriffe", query] as const,
};

export const accountKeys = {
  account: ["konto"] as const,
  linkedAccounts: ["konten"] as const,
  twoFactorPolicy: ["zwei-faktor"] as const,
};

export const documentKeys = {
  /** Präfix aller Listen, nur zum Invalidieren */
  lists: ["dokumente"] as const,
  list: (search: string, group: ListGroup, filter: string, page: number, pageSize: number, sort: SortOrder) =>
    ["dokumente", search, group, filter, page, pageSize, sort] as const,
  quickSearch: (search: string) => ["schnellsuche", search] as const,
  detail: (id: string) => ["dokument", id] as const,
  history: (id: string) => ["verlauf", id] as const,
  content: (id: string) => ["inhalt", id] as const,
  derivations: (id: string) => ["ableitungen", id] as const,
  pages: (id: string) => ["seiten", id] as const,
  mail: (id: string) => ["mail", id] as const,
  deliveries: (id: string) => ["zustellungen", id] as const,
  notes: (id: string) => ["notizen", id] as const,
  links: (id: string) => ["links", id] as const,
  forwardings: (id: string) => ["weitergaben", id] as const,
  similar: (id: string) => ["aehnliche", id] as const,
  suggestion: (id: string) => ["vorschlag", id] as const,
  deletions: ["loeschungen"] as const,
  processing: ["verarbeitung"] as const,
  /** Dateien, die über „Teilen“ an die App gegeben wurden */
  sharedFiles: ["geteilt"] as const,
};

export const organizationKeys = {
  tags: ["tags"] as const,
  correspondents: ["korrespondenten"] as const,
  documentTypes: ["dokumenttypen"] as const,
  fields: ["felder"] as const,
  rules: ["regeln"] as const,
};

export const retentionKeys = {
  templates: ["fristvorlagen"] as const,
  preview: (kind: RetentionKind, created: string, voluntaryUntil: string) =>
    ["fristvorschau", kind, created, voluntaryUntil] as const,
  holds: ["sperren"] as const,
  overview: ["uebersicht"] as const,
};

export const auditKeys = {
  chain: ["kette"] as const,
  audit: (withFiles: boolean) => ["pruefung", withFiles] as const,
  timestamps: ["zeitstempel"] as const,
};

export const mailboxKeys = {
  mailboxes: ["quellen"] as const,
  actions: (id: string) => ["quelle-aktionen", id] as const,
  folders: (id: string) => ["quelle-ordner", id] as const,
  fetchedFolders: (id: string) => ["quelle-abgerufene-ordner", id] as const,
  oauthProviders: ["oauth"] as const,
  company: (provider: string) => ["firmenzugang", provider] as const,
};

export const paperlessKeys = {
  sources: ["paperless-quellen"] as const,
  imports: ["importe"] as const,
  /** Mit der Fehlerzahl des Laufs, damit neue Fehler neu geladen werden */
  errors: (runId: string, errorCount: number) => ["import-fehler", runId, errorCount] as const,
  mappings: ["import-zuordnungen"] as const,
};

export const operationKeys = {
  status: ["status"] as const,
  health: ["betrieb"] as const,
  versionCheck: ["versionspruefung"] as const,
  settings: ["einstellungen"] as const,
  procedureDocumentation: ["verfahrensdoku"] as const,
  notifications: ["benachrichtigungen"] as const,
  webhooks: ["webhooks"] as const,
};

export const startKeys = {
  start: ["start"] as const,
  views: ["ansichten"] as const,
  tiles: ["startKacheln"] as const,
};

export const workflowKeys = {
  workflows: ["workflows"] as const,
  runs: ["workflowLaeufe"] as const,
};
