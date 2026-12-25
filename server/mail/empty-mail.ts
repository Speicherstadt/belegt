/*
 * Eine Mail ohne Inhalt ist kein Original, sondern eine misslungene Lieferung: Manche Server antworten mit null Bytes,
 * statt eine beschädigte Mail abzulehnen. Als Dokument archiviert, gälte sie als gesichert, und eine Aktion nach dem
 * Abholen dürfte das Original löschen
 */

/** Tabulator, Zeilenende, Leerzeichen */
const BLANK = new Set([9, 10, 13, 32]);

/** Nichts oder nur Leerraum; hört beim ersten anderen Zeichen auf */
export const isEmptyMail = (raw: Uint8Array): boolean => raw.every((byte) => BLANK.has(byte));

export class EmptyMailError extends Error {
  constructor() {
    super("Die Mail ist leer");
  }
}
