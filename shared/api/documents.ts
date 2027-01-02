import type {
  classificationsTable,
  deletionsTable,
  documentsTable,
  holdsTable,
  mailDeliveries,
  retentionExtensionsTable,
} from "../../server/db/schema.ts";
import type { RetentionKind } from "../retention.ts";
import type { Suggestion } from "../rules.ts";
import type { Named, Organization, ResolvedSuggestion, TagShort } from "./organization.ts";

/*
 * Antworten zu Dokumenten, Einordnung, Löschung, Mails, Vorschlägen, Verlauf und Links (docs/api.md). Der Server baut
 * sie mit diesen Typen; die Oberfläche liest sie über Serialized (src/lib/api-dokumente.ts).
 */

/** Ein Dokument mit seiner Archivnummer (ASN), die ein Trigger beim Einfügen vergibt */
export type Document = typeof documentsTable.$inferSelect & { asn: number };
export type Classification = typeof classificationsTable.$inferSelect;
/** Verlängerte Aufbewahrung über das Fristende hinaus: bis zu einem Tag oder bis auf Weiteres (POST …/verlaengerung) */
export type RetentionExtension = typeof retentionExtensionsTable.$inferSelect;
export type Deletion = typeof deletionsTable.$inferSelect;
export type Hold = typeof holdsTable.$inferSelect;
/** GET /api/loeschungen: die Löschungen mit dem Dateinamen des Dokuments */
export type ListedDeletion = Deletion & { dateiname: string | null };

/** Ein Eintrag der Archivliste */
export interface Entry extends Document {
  /** Neueste Einordnung, NULL solange das Dokument im Eingang liegt */
  art: RetentionKind | null;
  fristBis: string | null;
  titel: string | null;
  tags: TagShort[];
  dokumenttyp: Named | null;
  /** Korrespondent aus der Liste mit seinem heutigen Namen */
  korrespondent: Named | null;
  /** Ob es ein Vorschaubild gibt (GET /api/dokumente/:id/vorschaubild) */
  vorschaubild: boolean;
  /** Seitenzahl, wenn bekannt (PDF und Office-Dateien mit Ansicht, nach dem Vorschaubild) */
  seiten: number | null;
  /**
   * Nur bei einer Suche: ein Ausschnitt aus dem Text, in dem sie trifft; Treffer zwischen \u0002 und \u0003 (die
   * Oberfläche macht daraus eine Markierung, ohne HTML vom Server). null ohne Treffer im Text
   */
  ausschnitt: string | null;
}

/** GET /api/dokumente/:id */
export type DocumentDetail = Document &
  Organization & {
    einordnung: Classification | null;
    /** null ohne Verlängerung oder nach dem Entfernen; fehlt in älteren Aufnahmen der Demo */
    verlaengerung?: RetentionExtension | null;
    /** Je anders als „frei“ eingeordnet: „Jetzt löschen“ gilt dann nicht, es braucht einen Antrag */
    vormalsAnders: boolean;
    loeschung: Deletion | null;
    ansicht: boolean;
    archivfassung: boolean;
  };

/** Zeilen des Verlaufs, ohne Notizen beim Prüfer */
export interface Event {
  seq: number;
  at: string;
  akteur: string | null;
  aktion: string;
  tabelle: string;
  /**
   * Bei Tags, Dokumenttyp, Korrespondent und Feldern: der Name (heute; null, wenn inzwischen gelöscht); bei einer
   * Einordnung ihr Korrespondent, wie er beim Einordnen hieß; bei Ableitungen die Operation
   */
  detail: string | null;
  /** Nur bei Ableitungen: aus einer Quelle abgeleitet oder ein neues Dokument daraus */
  richtung?: "aus" | "daraus";
}

export interface History {
  ereignisse: Event[];
  siegel: string | null;
}

/** Kopfdaten einer E-Rechnung (EN 16931) */
export interface EInvoice {
  syntax: "cii" | "ubl";
  /** BT-1 */
  nummer: string | null;
  /** BT-2, JJJJ-MM-TT */
  datum: string | null;
  /** BT-3: 380 Rechnung, 381 Gutschrift, … */
  typ: string | null;
  /** BT-27 */
  verkaeufer: string | null;
  /** BT-44 */
  kaeufer: string | null;
  /** BT-112, Gesamtbetrag mit Umsatzsteuer, in Cent */
  bruttoCent: number | null;
  /** BT-5 */
  waehrung: string | null;
}

export interface EInvoiceMessage {
  stufe: "fehler" | "warnung";
  /** Regel oder Schema-Fehler, etwa BR-CO-15 oder cvc-complex-type.2.4.a */
  code: string | null;
  text: string;
}

/** Ergebnis des KoSIT-Validators für eine E-Rechnung */
export interface EInvoiceCheck {
  gueltig: boolean;
  /** Erkanntes Szenario, etwa „EN16931 XRechnung (UBL Invoice)“; null, wenn keins passte */
  szenario: string | null;
  fehler: number;
  warnungen: number;
  /** Die ersten Fehler und Warnungen, gekürzt */
  meldungen: EInvoiceMessage[];
}

/** GET /api/dokumente/:id/inhalt; null, solange nichts gelesen ist */
export interface Content {
  erechnung: EInvoice | null;
  fehler: string | null;
  ocr: boolean;
  /** Nur wenn die Texterkennung nicht alle Seiten des PDFs gelesen hat: wie viele davon und wie viele es sind */
  ocrSeiten: { gelesen: number; gesamt: number } | null;
  textLaenge: number;
  pruefung: (EInvoiceCheck & { geprueftAm: string }) | null;
}

/** Wie sicher ein gelernter Vorschlag ist und woraus er gelernt ist */
export interface Explanation {
  /** Sicherheit zwischen 0 und 1 */
  sicherheit: number;
  /** Aus so vielen Dokumenten dieser Klasse gelernt */
  anzahl: number;
  /** Wörter des Dokuments, die am meisten für die Klasse sprechen */
  woerter: string[];
}

export interface LearnedSuggestion {
  art: ({ wert: RetentionKind } & Explanation) | null;
  korrespondent: (Named & Explanation) | null;
  dokumenttyp: (Named & Explanation) | null;
  tags: (TagShort & Explanation)[];
}

/** Vorschlag des Sprachmodells (server/ai/) */
export interface AiSuggestion {
  art: RetentionKind;
  entstanden: string | null;
  titel: string | null;
  korrespondent: string | null;
  begruendung: string;
  modell: string;
  ordnung: ResolvedSuggestion | null;
}

/** Titel, Korrespondent und Entstehung aus einem Import (Paperless-ngx) */
export interface ImportSuggestion {
  titel: string | null;
  korrespondent: string | null;
  entstanden: string | null;
  herkunft: "Paperless-ngx";
}

/** GET /api/dokumente/:id/vorschlag */
export interface Suggestions {
  vorschlag: (Suggestion & { ordnung: ResolvedSuggestion | null }) | null;
  /** Aus den Zuordnungsregeln an Korrespondenten, Dokumenttypen und Tags */
  zuordnung: (ResolvedSuggestion & { uebersprungen: string[] }) | null;
  /** Aus den eigenen Einordnungen gelernt; ohne, was Regel und Zuordnungsregel schon vorschlagen */
  gelernt: LearnedSuggestion | null;
  erechnung: EInvoice | null;
  ki: AiSuggestion | null;
  import: ImportSuggestion | null;
}

export interface MailView {
  messageId: string | null;
  von: string | null;
  an: string[];
  /** „Cc“; null heißt unbekannt (archiviert, bevor Belegt es gespeichert hat), eine leere Liste keine */
  kopie: string[] | null;
  /**
   * Gesetzt, wenn das Original ein Journalbericht von Exchange ist: Die Angaben kommen dann aus der enthaltenen Mail,
   * und den Bericht selbst bekommen Mitarbeiter und Tokens nicht, denn er nennt BCC. Beim unlesbaren fehlt der Text
   */
  journalbericht: Exclude<DeliveryOrigin, "umschlag"> | null;
  betreff: string;
  gesendetAm: string | null;
  text: string;
  /** vorhanden: lag schon als Dokument im Archiv, als die Mail kam (mail_verweise) */
  anhaenge: {
    dokumentId: string;
    dateiname: string | null;
    mimeType: string;
    eingebettet: boolean;
    vorhanden: boolean;
  }[];
  /** Mails derselben Unterhaltung, nach Sendezeit; enthält die Mail selbst */
  unterhaltung: { dokumentId: string; betreff: string; von: string | null; gesendetAm: string | null }[];
  /** Ist das Dokument ein Anhang, die Mail, zu der es gehört */
  ausMail: string | null;
}

/** Woher eine Zustellung ihre Angaben hat (server/db/schema-mail.ts) */
export type DeliveryOrigin = "umschlag" | "journalbericht" | "unlesbarer_bericht";

/** GET /api/dokumente/:id/zustellungen: Umschlag einer Zustellung über das SMTP-Journal, auch mit BCC */
export type MailDelivery = typeof mailDeliveries.$inferSelect;

/** POST /api/mails */
export interface MailImport {
  neu: string[];
  /** schon vorhanden (gleiche Rohdaten): nicht doppelt aufgenommen */
  doppelt: string[];
  /** Anhänge neuer Mails, die schon als Dokument im Archiv lagen: die Mail verweist auf das vorhandene */
  anhaengeVorhanden: number;
  /** Bei einer Outlook-Datei (PST, OST) das Dokument der Datei selbst */
  pst?: string;
  /** Mails, Ordner oder Anhänge der Outlook-Datei, die sich nicht übernehmen ließen; sie stehen nur in der Datei selbst */
  nichtGelesen?: number;
  /** Leere Mails in einem Archiv (MBOX, PST), übersprungen */
  leer?: number;
  /** Das Lesen der Outlook-Datei brach vorher ab; wie viele Mails fehlen, ist nicht bekannt */
  unvollstaendig?: true;
}

/** Eine Mail im Archiv zu einer angefragten Message-ID; fälschungssicher ist die nicht */
export interface ArchivedMail {
  /** So, wie gefragt wurde, mit oder ohne spitze Klammern */
  messageId: string;
  dokumentId: string;
}

/** POST /api/mails/vorhanden: nur Treffer; was fehlt, nicht sichtbar oder gelöscht ist, steht nicht darin */
export interface ArchivedMails {
  vorhanden: ArchivedMail[];
}

export interface Note {
  id: string;
  text: string;
  erstelltVon: string;
  erstelltAm: string;
}

/** Ein gültiger geteilter Link (docs/teilen.md); den Link selbst gibt es nur beim Anlegen */
export interface SharedLink {
  id: string;
  erstelltVon: string;
  erstelltAm: Date;
  gueltigBis: Date;
  abrufe: number;
  letzterAbruf: Date | null;
}

/** Ein Link, wie Teilen und Freigabe ihn einmal zeigen */
export interface IssuedLink {
  url: string;
  gueltigBis: Date;
}

/** Ein anderes Dokument, aus dem dieses abgeleitet ist oder das daraus abgeleitet wurde */
export interface Derivation {
  dokumentId: string;
  dateiname: string | null;
  titel: string | null;
  asn: number;
  operation: "drehen" | "entfernen" | "teilen" | "zusammenfuegen";
  parameter: Record<string, unknown>;
  position: number;
  akteur: string;
  erstelltAm: string;
  geloescht: boolean;
}

export interface Derivations {
  aus: Derivation[];
  daraus: Derivation[];
}

export interface Similar {
  id: string;
  asn: number;
  dateiname: string | null;
  titel: string | null;
  mimeType: string;
  vorschaubild: boolean;
}

/** Zahl der Seiten eines PDFs und die Größe der ersten 200 in Punkt */
export interface PageCount {
  anzahl: number;
  groessen?: { breite: number; hoehe: number }[];
}

/** POST /api/dokumente/:id/links: der Link selbst, nur dieses eine Mal */
export interface NewSharedLink extends IssuedLink {
  id: string;
}

/** Neue Dokumente aus den Seiten eines anderen (POST /api/dokumente/:id/seiten) */
export interface DerivedDocuments {
  dokumente: Document[];
}

/** 409 beim Hochladen: das vorhandene Dokument; id und asn null, wenn der Zugang es nicht sehen darf */
export type ExistingDocument = { id: string; asn: number } | { id: null; asn: null };

/** Ordner, den Belegt fürs Zurücklegen von Mails vorschlägt und bei Bedarf anlegt */
export const RETURN_FOLDER = "Aus dem Archiv";

/** Viele Mailserver unterscheiden bei Ordnern keine Groß- und Kleinschreibung */
export const sameFolderName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Der Ordner fürs Zurücklegen auf der obersten Ebene. Manche IMAP-Server legen Ordner nur unter INBOX an, andere unter
 * einem eigenen Präfix wie „Mail/“, das nur kennt, wer verbunden ist
 */
export const isReturnFolder = (path: string, prefix = "") =>
  sameFolderName(
    prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path.replace(/^INBOX[./]/i, ""),
    RETURN_FOLDER,
  );

/** POST /api/dokumente/:id/zuruecklegen */
export interface MailReturn {
  /** vorhanden: Das Postfach hatte die Mail schon, Belegt hat keine zweite abgelegt; bei JMAP kam sie nur in den Ordner */
  ergebnis: "abgelegt" | "vorhanden";
  /** Benutzer des Postfachs */
  postfach: string;
  ordner: string;
  /** Liefert das Postfach die Mail Byte für Byte wie abgelegt? null: ließ sich nicht prüfen */
  unveraendert: boolean | null;
}
