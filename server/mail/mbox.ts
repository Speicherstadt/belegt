/*
 * Teilt ein MBOX-Archiv (Export aus Thunderbird, Google Takeout und anderen) in einzelne Mails. Eine Mail beginnt mit
 * einer Zeile „From “ am Zeilenanfang (RFC 4155). Zeilen im Text, die selbst mit „From “ beginnen, sind beim
 * Schreiben mit „>“ maskiert (mboxrd: „>From “, „>>From “); beim Lesen fällt genau ein „>“ weg. Die Trennzeile
 * gehört nicht zur Mail.
 */

const SEPARATOR = /^From [^\r\n]*\r?\n/gm;
const ESCAPED_FROM = /^>(>*From )/gm;

/** Die Mails des Archivs als Rohdaten, in ihrer Reihenfolge */
export function splitMbox(archive: Uint8Array): Uint8Array[] {
  // latin1 bildet jedes Byte auf genau ein Zeichen ab: die Rohdaten bleiben Byte für Byte erhalten
  const text = Buffer.from(archive).toString("latin1");
  const starts = [...text.matchAll(SEPARATOR)].map((t) => ({ separator: t.index, content: t.index + t[0].length }));
  return starts.map((s, i) => {
    // Die Leerzeile nach jeder Mail, auch nach der letzten, gehört zum Format, nicht zur Mail (RFC 4155)
    const mail = text.slice(s.content, starts[i + 1]?.separator ?? text.length).replace(/(\r?\n)\r?\n$/, "$1");
    return new Uint8Array(Buffer.from(mail.replace(ESCAPED_FROM, "$1"), "latin1"));
  });
}
