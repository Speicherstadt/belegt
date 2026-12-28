/* Zugriffsprotokoll, was Server und Oberfläche teilen (docs/zugriffsprotokoll.md#zugriffsprotokoll) */

/** Art eines Zugriffs, wie sie in der Tabelle zugriffe steht */
export const ACCESS_KINDS = [
  "geoeffnet",
  "original",
  "enthaltene_mail",
  "durchsuchbar",
  "ansicht",
  "zip",
  "z3",
  "oeffnen_mit",
  "zurueckgelegt",
  "mcp",
  "workflow",
] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];

/** `code` der Antwort 503, wenn der Eintrag scheiterte und Belegt deshalb nichts herausgibt */
export const ACCESS_NOT_LOGGED = "not_logged";

/** `code` der Antwort 503, wenn die Änderung gespeichert ist und nur der Eintrag scheiterte */
export const SAVED_NOT_LOGGED = "saved_not_logged";

/** Vorschlag beim Einschalten, bewusst kurz */
export const SUGGESTED_DAYS = 30;
export const MAX_DAYS = 3650;
