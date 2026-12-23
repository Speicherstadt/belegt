import type {
  mailboxSourcesTable,
  mailRulesTable,
  settingsTable,
  timestampsTable,
  webhooks,
} from "../../server/db/schema.ts";
import type { RetentionPeriod } from "../retention.ts";
import type { ResolvedSuggestion } from "./organization.ts";

/*
 * Antworten zu Regeln, Postfächern, Webhooks, Fristen, Prüfung und Zeitstempeln (docs/api.md); die Oberfläche liest
 * sie über src/lib/api-betrieb.ts
 */

/** Eine Regel, wie Anlegen und Schalten sie liefern: der Vorschlag noch mit IDs */
export type Rule = typeof mailRulesTable.$inferSelect;

/** GET /api/regeln: der Vorschlag mit Namen statt IDs */
export type ListedRule = Omit<Rule, "ordnung"> & { ordnung: ResolvedSuggestion | null };

/** Ein Postfach ohne Passwort und Token */
export type MailSource = Omit<typeof mailboxSourcesTable.$inferSelect, "ciphertext">;

/** POST /api/quellen/:id/abrufen */
export interface FetchResult {
  neu: number;
  doppelt: number;
  /** Anhänge neuer Mails, die schon als Dokument im Archiv lagen (server/dokumente/doppelt.ts) */
  anhaengeVorhanden: number;
  fehler: string | null;
  /** Für dieses Postfach lief schon ein Abruf (Worker, „Jetzt abrufen“, erster Abruf): dieser Aufruf hat nichts getan */
  laeuft?: true;
}

/** Ordner eines Postfachs: id ist bei IMAP der Pfad, bei JMAP die Mailbox-ID; Verschieben in einen Papierkorb gilt wie Löschen */
export interface MailboxFolder {
  id: string;
  pfad: string;
  papierkorb: boolean;
}

export interface MailboxFolders {
  ordner: MailboxFolder[];
}

/** GET /api/quellen/:id/aktionen: was Belegt im Postfach nach dem Abholen getan hat */
export interface MailboxActionLog {
  stand: { offen: number; erledigt: number; entfallen: number; fehlgeschlagen: number };
  eintraege: {
    id: string;
    dokumentId: string;
    aktion: "keine" | "gelesen" | "markieren" | "verschieben" | "loeschen";
    ziel: string | null;
    ordner: string;
    uidValidity: number | null;
    uid: number | null;
    jmapId: string | null;
    ergebnis: "ausgefuehrt" | "entfallen" | "fehler";
    meldung: string | null;
    zeit: Date;
  }[];
  /** Dateien liegen in S3 mit Object Lock: „erst nach Sperre“ ist möglich */
  objektsperre: boolean;
}

/** GET /api/oauth: welche Anbieter eingerichtet sind und wohin sie zurückleiten */
export interface OAuthProviders {
  anbieter: ("microsoft" | "google")[];
  rueckkehr: string;
}

/** Ein Webhook ohne sein Geheimnis */
export type Webhook = Omit<typeof webhooks.$inferSelect, "ciphertext">;

/** POST /api/webhooks: das Geheimnis zum Signieren steht nur in dieser Antwort */
export type NewWebhook = Webhook & { geheimnis: string };

/** Angaben zum Betrieb (GoBD-Kern) und die Aufsicht, die die Frist für Buchungsbelege verlängert */
export type CompanySettings = typeof settingsTable.$inferSelect;

/** Eigene Fristvorlage: Name und Dauer in Monaten (server/retention-templates/) */
export interface RetentionTemplate {
  id: string;
  name: string;
  monate: number;
}

/** GET /api/fristen/vorschau; `gesperrt` fehlt für Mitarbeiter */
export type RetentionPreview = RetentionPeriod & { jahre: number | null; gesperrt?: boolean };

/** GET /api/fristen/uebersicht: Zahlen für die Seite Fristen */
export interface RetentionOverview {
  gesamt: number;
  offen: number;
  jeArt: Record<string, number>;
  gesperrt: number;
  loeschbar: number;
}

/** Ein Befund zu Hash-Kette, Kopf, Siegeln oder einer Datei */
export interface Finding {
  art: string;
  tabelle: string;
  zeile: string | null;
  seq: number | null;
  befund: string;
}

/** Was zu einem Prüfbericht neben den Befunden gehört (server/pruefung/bericht.ts) */
export interface AuditReport {
  zeitpunkt: string;
  pruefwert: string | null;
  dokumente: number;
  geloescht: number;
  siegel: number;
  protokoll: number;
  /** Der neueste Zeitstempel über die Kette (RFC 3161) */
  zeitstempel: { seq: number; zeit: string; dienst: string } | null;
}

/** GET /api/pruefung */
export interface Audit {
  ok: boolean;
  befunde: Finding[];
  /** Nur mit ?dateien=1 */
  dateienGeprueft?: number;
  bericht: AuditReport;
}

/** Ein gespeicherter Lauf der Prüfung von Kette, Kopf und Siegeln (server/pruefung/kette.ts) */
export interface ChainCheck {
  geprueftAm: string;
  ok: boolean;
  befunde: number;
  befundListe: Finding[];
  eintraege: number;
  dauerMs: number;
  ausgeloestVon: string;
}

/** GET /api/kette: der letzte Lauf und der neueste Zeitstempel */
export interface ChainState {
  lauf: ChainCheck | null;
  zeitstempel: AuditReport["zeitstempel"];
}

/** Ein Zeitstempel über die Kette, ohne das Token selbst */
export type Timestamp = Pick<
  typeof timestampsTable.$inferSelect,
  "id" | "seq" | "hash" | "dienst" | "zeit" | "seriennummer"
>;

/** Beim Anlegen eines Postfachs: woran die Prüfung der Verbindung scheiterte */
export type MailboxCheckReason = "anmeldung" | "server" | "ordner" | "zeit" | "unbekannt";
