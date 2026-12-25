/* Antworten der Startseite, gespeicherter Ansichten und der Verarbeitung (docs/eingang.md#startseite, docs/api.md) */

export interface DeadlineEntry {
  id: string;
  asn: number;
  titel: string | null;
  dateiname: string | null;
  fristBis: string;
}

export interface Start {
  /** Im Eingang: noch nicht eingeordnet */
  eingang: number;
  gesamt: number;
  /** In diesem Kalenderjahr eingegangen */
  diesesJahr: number;
  /** Im Vorjahr bis zum selben Tag eingegangen, zum Vergleich mit diesesJahr */
  vorjahr: number;
  /** Eingänge je Monat der letzten zwölf Monate, der laufende zuletzt */
  verlauf: number[];
  /** Frist endet in den nächsten 90 Tagen (löschbar ab dem Tag danach); die nächsten fünf */
  fristen?: { anzahl: number; naechste: DeadlineEntry[] };
  loeschantraege?: number;
  sperren?: { aktiv: number; dokumente: number };
  quellen?: {
    postfaecher: {
      id: string;
      name: string;
      art: string;
      aktiv: boolean;
      letzterAbruf: string | null;
      letzterFehler: string | null;
      /** So viele Mails gab Google beim Abruf nicht heraus (server/mail/missing-mails.ts) */
      refusedMails: number;
    }[];
    /** Nur mit Eingangsordner: wann zuletzt ein Dokument von dort kam */
    ordner: { letzterEingang: string | null } | null;
    /** Der neueste Lauf aus Paperless-ngx */
    paperless: { status: string; fehler: number; uebernommen: number; zeitpunkt: string } | null;
  };
  /** Größe der Originale im Speicher, jede Datei einmal; ohne gelöschte */
  speicher?: {
    bytes: number;
    dateien: number;
    /** Datenträger mit den Originalen (DOCUMENTS_DIR); ohne ihn (S3) keine Angabe */
    datentraeger?: { gesamt: number; frei: number };
  };
}

/** Eine gespeicherte Ansicht des Archivs (shared/archive-view.ts) */
export interface SavedView {
  id: string;
  name: string;
  /** Suchparameter der Archivliste */
  parameter: Record<string, string>;
  fuerAlle: boolean;
  reihenfolge: number;
  /** Ob die angemeldete Person sie ändern darf (ihre eigene) */
  eigene: boolean;
}

/** GET und PUT /api/start/kacheln: die Ansichten als Kacheln der Startseite */
export interface StartTiles {
  ansichten: string[];
}

/** GET /api/verarbeitung: wie viele Dokumente noch auf das Lesen ihres Texts warten */
export interface Processing {
  textOffen: number;
}
