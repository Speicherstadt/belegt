/*
 * Der Kopf einer Mail Zeile für Zeile, wie er in der Datei steht, und Texte ohne Zeilen mit Blindkopien. postal-mime
 * übergeht Zeilen, die es nicht versteht; ob eine Mail Blindkopien nennt (bcc.ts), soll daran nicht hängen.
 */

export interface Head {
  fields: { name: string; value: string }[];
  /** Jede Zeile bis zur Leerzeile ist ein Feld oder dessen Fortsetzung */
  clear: boolean;
}

/** Ein Feld im Kopf (RFC 5322, 2.2); Leerzeichen vor dem Doppelpunkt kommen in alten Mails vor (4.5) */
const FIELD = /^([!-9;-~]+)[ \t]*:/;

/** Liest den Kopf Zeile für Zeile bis zur Leerzeile oder bis zur ersten Zeile, die nicht in einen Kopf gehört */
export function readHead(raw: Uint8Array): Head {
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const fields: Head["fields"] = [];
  const lines = function* () {
    for (const at = { start: 0 }; at.start < bytes.length; ) {
      const end = bytes.indexOf(10, at.start);
      yield bytes.toString("latin1", at.start, end < 0 ? bytes.length : end);
      at.start = end < 0 ? bytes.length : end + 1;
    }
  };
  for (const line of lines()) {
    const text = line.replace(/\r$/, "");
    if (!text) return { fields, clear: fields.length > 0 };
    // Ein einzelner Wagenrücklauf beginnt für manche Programme auch eine neue Zeile
    for (const piece of text.split("\r")) {
      const name = FIELD.exec(piece);
      if (name) fields.push({ name: name[1]!.toLowerCase(), value: piece.slice(name[0].length) });
      else if (/^[ \t]/.test(piece) && fields.length) fields.at(-1)!.value += piece;
      // „From …“ ohne Doppelpunkt ist die Trennzeile eines MBOX-Archivs
      else if (piece && (fields.length || !piece.startsWith("From "))) return { fields, clear: false };
    }
  }
  return { fields, clear: fields.length > 0 };
}

/**
 * Der Text einer Mail, die als Textdatei im Archiv liegt, ohne Zeilen mit Blindkopien, auch in Mails darin; jeder andere
 * Text bleibt, wie er ist. Sonst fände die Suche die Adressen und zeigte sie im Ausschnitt
 */
export function withoutBcc(text: string): string {
  const head = readHead(Buffer.from(text.slice(0, 1024 * 1024)));
  if (!head.fields.some((f) => ["from", "bcc", "resent-bcc"].includes(f.name))) return text;
  return text.replace(/^(?:resent-)?bcc[ \t]*:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*(?:\r?\n|\r|$)/gim, "");
}

/** Eine Zeile „Bcc:“ mit Fortsetzung im Block, den postal-mime vor den Text einer Mail im Text setzt */
const BLOCK = /^(-{10,}\r?\n(?:(?:From|Subject|Date|To|Cc):.*\n(?: +.*\n)*)*)Bcc:.*\n(?: +.*\n)*(?=-{10,}\r?$)/gm;
const HTML_BLOCK =
  /<div class="postal-email-header-key">Bcc<\/div><div class="postal-email-header-value">[\s\S]*?<\/div>/g;

/** Der Text einer Mail (postal-mime) ohne die Blindkopien einer Mail, die ohne eigene Datei im Text weitergeleitet ist */
export const withoutForwardedBcc = (text: string) => text.replace(BLOCK, "$1").replace(HTML_BLOCK, "");
