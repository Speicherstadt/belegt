import type { companyAccess, einstellungen, quellen, regeln, webhooks, zeitstempel } from "../../server/db/schema.ts";
import type { RetentionPeriod } from "../retention.ts";
import type { ResolvedSuggestion } from "./organization.ts";

/*
 * Antworten zu Regeln, Postfächern, Webhooks, Fristen, Prüfung und Zeitstempeln (docs/api.md); die Oberfläche liest
 * sie über src/lib/api-betrieb.ts
 */

/** Eine Regel, wie Anlegen und Schalten sie liefern: der Vorschlag noch mit IDs */
export type Rule = typeof regeln.$inferSelect;

/** GET /api/regeln: der Vorschlag mit Namen statt IDs */
export type ListedRule = Omit<Rule, "ordnung"> & { ordnung: ResolvedSuggestion | null };

/** Ein Postfach ohne Passwort und Token */
export type MailSource = Omit<typeof quellen.$inferSelect, "ciphertext" | "mailAngekommen"> & {
  /** Belegt darf dort Mails ablegen (POST /api/dokumente/:id/zuruecklegen) */
  ablage: boolean;
  /** So viele Mails kamen beim Abruf nicht an, bei IMAP und Google Workspace (server/mail/missing-mails.ts); nur in der Liste der Quellen */
  refusedMails?: number;
};

/** POST /api/quellen/:id/abrufen */
export interface FetchResult {
  neu: number;
  doppelt: number;
  /** Anhänge neuer Mails, die schon als Dokument im Archiv lagen (server/dokumente/doppelt.ts) */
  anhaengeVorhanden: number;
  fehler: string | null;
  /** Für dieses Postfach lief schon ein Abruf (Worker, „Jetzt abrufen“, erster Abruf): dieser Aufruf hat nichts getan */
  laeuft?: true;
  /** Das Postfach wurde währenddessen deaktiviert; was bis dahin kam, ist archiviert, der Rest nicht abgeholt */
  deaktiviert?: true;
  /** Google Workspace: Die Zeit eines Abrufs war um (server/mail/gmail-source.ts); der nächste macht genau dort weiter */
  unfertig?: true;
  /** IMAP und Google Workspace: So viele Mails kamen nicht an (server/mail/missing-mails.ts); das Postfach gilt trotzdem als abgerufen, jeder Abruf versucht sie wieder */
  refused?: number;
}

/** Ordner eines Postfachs: id ist bei IMAP der Pfad, bei JMAP die Mailbox-ID; Verschieben in einen Papierkorb gilt wie Löschen */
export interface MailboxFolder {
  id: string;
  pfad: string;
  papierkorb: boolean;
  /** Der Ordner für gesendete Mails (nur IMAP) */
  gesendet?: true;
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

/** GET /api/quellen/:id/abgerufene-ordner: ein Ordner eines Postfachs, das mit allen Ordnern angebunden ist */
export interface FetchedFolder {
  ordner: string;
  /** eigene_quelle: ruft eine andere Quelle desselben Postfachs ab */
  stand: "abgerufen" | "ausgenommen" | "eigene_quelle";
  fehler: string | null;
}

export interface FetchedFolders {
  ordner: FetchedFolder[];
}

/** Zugang als App zu allen Postfächern einer Firma, ohne sein Geheimnis */
export type CompanyAccess = Omit<typeof companyAccess.$inferSelect, "ciphertext">;

/** Ein Postfach aus der Liste des Anbieters; abgerufen nur, wenn alleOrdner gilt oder ordner nicht leer ist */
export interface CompanyMailbox {
  id: string;
  adresse: string;
  name: string;
  gefundenAm: Date;
  verschwundenAm: Date | null;
  /** false: neu oder verschwunden, und der Inhaber hat den Hinweis noch nicht bestätigt */
  gesehen: boolean;
  /** Einzeln angebundene Ordner, auch deaktivierte */
  ordner: string[];
  /** Die davon, die Belegt gerade nicht abruft */
  deaktiviert: string[];
  /** Mit allen Ordnern angebunden, auch künftigen; null: nicht so angebunden */
  alleOrdner: "aktiv" | "deaktiviert" | null;
}

/** GET /api/firmenzugang */
export interface CompanyMailboxes {
  zugang: CompanyAccess | null;
  postfaecher: CompanyMailbox[];
}

/** Woran PUT /api/firmenzugang scheitert: Anmeldung der App, Liste der Postfächer oder das Postfach zum Prüfen */
export type CompanyAccessCheckReason = "app" | "verzeichnis" | "postfach";

/** Was POST /api/firmenpostfaecher/:id/verbinden anbindet: alle Ordner mit Mails oder nur diese zwei, ohne Unterordner */
export const COMPANY_FOLDERS = ["posteingang", "gesendet"] as const;
export type CompanyFolderChoice = "alle" | CompanyFolder[];
export type CompanyFolder = (typeof COMPANY_FOLDERS)[number];

/** Ein Webhook ohne sein Geheimnis */
export type Webhook = Omit<typeof webhooks.$inferSelect, "ciphertext">;

/** POST /api/webhooks: das Geheimnis zum Signieren steht nur in dieser Antwort */
export type NewWebhook = Webhook & { geheimnis: string };

/** Angaben zum Betrieb (GoBD-Kern) und die Aufsicht, die die Frist für Buchungsbelege verlängert */
export type CompanySettings = typeof einstellungen.$inferSelect;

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

/** Dateien im Speicher ohne Dokument; mit den ersten Namen */
export interface UnusedFiles {
  anzahl: number;
  namen: string[];
}

/** GET /api/pruefung */
export interface Audit {
  ok: boolean;
  befunde: Finding[];
  /** Nur mit ?dateien=1 */
  dateienGeprueft?: number;
  /** Nur mit ?dateien=1; kein Befund (server/dokumente/check-files.ts) */
  ohneDokument?: UnusedFiles;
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
  typeof zeitstempel.$inferSelect,
  "id" | "seq" | "hash" | "dienst" | "zeit" | "seriennummer"
>;

/** Beim Anlegen eines Postfachs: woran die Prüfung der Verbindung scheiterte */
export type MailboxCheckReason = "anmeldung" | "server" | "ordner" | "zeit" | "unbekannt";
