/** Ein Zustand des Firmenzugangs, den der Inhaber beheben kann; die Meldung geht so an ihn */
export class CompanyAccessError extends Error {}
export const NO_COMPANY_ACCESS =
  "Der Firmenzugang zu diesem Postfach ist entfernt. Richte ihn neu ein und binde es dort wieder an.";
