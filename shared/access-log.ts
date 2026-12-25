/* Zugriffsprotokoll, was Server und Oberfläche teilen (docs/zugaenge.md#zugriffsprotokoll) */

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
  "mcp",
  "workflow",
] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];

/** Vorschlag beim Einschalten, bewusst kurz */
export const SUGGESTED_DAYS = 30;
export const MAX_DAYS = 3650;
