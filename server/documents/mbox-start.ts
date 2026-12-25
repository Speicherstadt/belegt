/* Woran eine MBOX-Datei zu erkennen ist, für den Import (server/mail/mbox.ts) und den Typ eines Dokuments */

/** Vor der ersten Trennzeile dürfen eine Bytefolge-Marke (UTF-8) und Leerzeilen stehen */
export const ANFANG = /^(?:\xEF\xBB\xBF)?(?:[ \t]*\r?\n)*(?=From )/;

/** Wochentag, Uhrzeit und Jahr wie in „From a@example.com Tue Nov  3 08:12:04 2026“ */
export const MIT_DATUM = /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b.*\b\d{1,2}:\d{2}\b.*\b\d{4}\b/;

/**
 * Strenger als istMbox (server/mail/mbox.ts), für Dateien, die niemand als Mails importiert: Die erste Zeile nennt
 * Wochentag, Uhrzeit und Jahr, und danach kommt eine Kopfzeile. Ein Brief oder Termin, der mit „From“ beginnt, ist
 * kein Archiv
 */
export function isDatedMbox(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes.subarray(0, 4096)).toString("latin1");
  const start = ANFANG.exec(text)?.[0].length;
  if (start === undefined) return false;
  const [line = "", next = ""] = text.slice(start).split("\n", 2);
  return MIT_DATUM.test(line) && /^(?:>From |[!-9;-~]+[ \t]*:)/.test(next);
}
