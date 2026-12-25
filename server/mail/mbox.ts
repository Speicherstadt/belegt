/*
 * Teilt ein MBOX-Archiv (Export aus Thunderbird, Google Takeout und anderen) in einzelne Mails. Eine Mail beginnt mit
 * einer Zeile „From “ am Zeilenanfang (RFC 4155). Zeilen im Text, die selbst mit „From “ beginnen, sind beim
 * Schreiben mit „>“ maskiert (mboxrd: „>From “, „>>From “); beim Lesen fällt genau ein „>“ weg. Die Trennzeile
 * gehört nicht zur Mail. Manche Programme maskieren nicht; deshalb trennt eine Zeile nur, wenn sie danach aussieht.
 */

/** Vor der ersten Trennzeile dürfen eine Bytefolge-Marke (UTF-8) und Leerzeilen stehen */
const ANFANG = /^(?:\xEF\xBB\xBF)?(?:[ \t]*\r?\n)*(?=From )/;
const FROM_ZEILE = /^From [^\r\n]*\r?\n/gm;
/** Wochentag, Uhrzeit und Jahr wie in „From a@example.com Tue Nov  3 08:12:04 2026“ */
const MIT_DATUM = /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b.*\b\d{1,2}:\d{2}\b.*\b\d{4}\b/;
const KOPFZEILE = /[!-9;-~]+[ \t]*:/y;
const MASKIERT = /^>(>*From )/gm;

/** Trennt die Zeile zwei Mails? Mit Datum immer, ohne nur nach einer Leerzeile und vor einer Kopfzeile */
function istTrenner(text: string, { index, 0: zeile }: RegExpExecArray): boolean {
  if (index === 0 || MIT_DATUM.test(zeile)) return true;
  if (!/\n\r?\n$/.test(text.slice(Math.max(0, index - 3), index))) return false;
  KOPFZEILE.lastIndex = index + zeile.length;
  return KOPFZEILE.test(text);
}

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

/** Ein MBOX-Archiv beginnt mit einer From-Zeile (RFC 4155), eine einzelne Mail nicht */
export function istMbox(bytes: Uint8Array): boolean {
  if (latin1(bytes.subarray(0, 5)) === "From ") return true;
  // Nach Leerzeilen könnte es auch der Text einer Mail ohne Kopf sein; dort muss die Zeile ein Datum haben
  const text = latin1(bytes.subarray(0, 1000));
  const anfang = ANFANG.exec(text)?.[0].length;
  return anfang !== undefined && MIT_DATUM.test(text.slice(anfang).split("\n", 1)[0]!);
}

/** Die Mails des Archivs als Rohdaten, in ihrer Reihenfolge */
export function mboxAufteilen(archiv: Uint8Array): Uint8Array[] {
  // latin1 bildet jedes Byte auf genau ein Zeichen ab: die Rohdaten bleiben Byte für Byte erhalten
  const text = latin1(archiv).replace(ANFANG, "");
  const starts = [...text.matchAll(FROM_ZEILE)]
    .filter((t) => istTrenner(text, t))
    .map((t) => ({ trenner: t.index, inhalt: t.index + t[0].length }));
  return starts.map((s, i) => {
    // Die Leerzeile nach jeder Mail, auch nach der letzten, gehört zum Format, nicht zur Mail (RFC 4155)
    const mail = text.slice(s.inhalt, starts[i + 1]?.trenner ?? text.length).replace(/(\r?\n)\r?\n$/, "$1");
    return new Uint8Array(Buffer.from(mail.replace(MASKIERT, "$1"), "latin1"));
  });
}
