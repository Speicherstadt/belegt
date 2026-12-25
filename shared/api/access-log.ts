import type { AccessKind } from "../access-log.ts";

/* Antworten zum Zugriffsprotokoll (docs/api.md), nur für den Inhaber */

/** GET und PUT /api/zugriffsprotokoll */
export interface AccessLogSettings {
  an: boolean;
  /** Aufbewahrung in Tagen */
  tage: number;
}

export interface AccessPerson {
  art: "person" | "token" | "workflow";
  id: string;
  /** E-Mail-Adresse, Name des API-Tokens oder des Workflows */
  name: string;
}

export interface AccessEntry {
  id: number;
  zeit: string;
  art: AccessKind;
  wer: AccessPerson & { entzogen: boolean };
  /** Weitergabe durch einen Workflow, auf die der Empfänger beim letzten Versuch nicht geantwortet hat */
  ohneAntwort: boolean;
  dokument: { id: string; asn: number; name: string | null; geloescht: boolean };
}

/** GET /api/zugriffe */
export interface AccessPage {
  eintraege: AccessEntry[];
  gesamt: number;
  proSeite: number;
  /** Alle, die innerhalb der Frist zugegriffen haben, für den Filter */
  wer: AccessPerson[];
}
