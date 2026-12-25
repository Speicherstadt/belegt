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

/** So weit liest Belegt den Kopf; gewöhnlich hat er wenige KB. Endet er bis dahin nicht, ist er unklar */
const MAX_HEAD = 1024 * 1024;

/**
 * Was vor dem Kopf stehen kann: Leerraum, ein Byte Order Mark und eine maskierte Trennzeile „>From …“. Manche Programme
 * lesen den Kopf dahinter trotzdem, die Felder zählen also; klar ist er dann aber nicht
 */
const BEFORE = /^(?:\u00ef\u00bb\u00bf|\s*$|>+From )/;

/**
 * Liest den Kopf Zeile für Zeile bis zur Leerzeile oder bis zur ersten Zeile, die nicht in einen Kopf gehört. Danach
 * richten sich die Herausgabe (bcc.ts) und der Suchtext (withoutBcc)
 */
export function readHead(raw: Uint8Array): Head {
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, Math.min(raw.byteLength, MAX_HEAD));
  const fields: Head["fields"] = [];
  const state = { clear: true };
  const lines = function* () {
    for (const at = { start: 0 }; at.start < bytes.length; ) {
      const end = bytes.indexOf(10, at.start);
      yield bytes.toString("latin1", at.start, end < 0 ? bytes.length : end);
      at.start = end < 0 ? bytes.length : end + 1;
    }
  };
  for (const line of lines()) {
    const text = line.replace(/\r$/, "");
    if (!text && fields.length) return { fields, clear: state.clear };
    // Ein einzelner Wagenrücklauf beginnt für manche Programme auch eine neue Zeile
    for (const part of text.split("\r")) {
      const before = fields.length ? null : BEFORE.exec(part);
      if (before) state.clear = false;
      const piece = before ? (part.startsWith(">") ? "" : part.slice(before[0].length)) : part;
      const name = FIELD.exec(piece);
      if (name) fields.push({ name: name[1]!.toLowerCase(), value: piece.slice(name[0].length) });
      else if (/^[ \t]/.test(piece) && fields.length) fields.at(-1)!.value += piece;
      // „From …“ ohne Doppelpunkt ist die Trennzeile eines MBOX-Archivs
      else if (piece && (fields.length || !piece.startsWith("From "))) return { fields, clear: false };
    }
  }
  return { fields, clear: state.clear && fields.length > 0 && raw.byteLength <= MAX_HEAD };
}

/**
 * Der Text einer Mail, die als Textdatei im Archiv liegt, ohne Zeilen mit Blindkopien, auch in Mails darin; jeder andere
 * Text bleibt, wie er ist. Sonst fände die Suche die Adressen und zeigte sie im Ausschnitt. isMail: Die Datei gilt nach
 * Typ oder Endung als Mail, auch wenn ihr Kopf sich nicht lesen lässt
 */
export function withoutBcc(text: string, isMail = false): string {
  const head = isMail ? null : readHead(Buffer.from(text.slice(0, MAX_HEAD)));
  if (head && !head.fields.some((f) => ["from", "bcc", "resent-bcc"].includes(f.name))) return text;
  return text.replace(/^(?:resent-)?bcc[ \t]*:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*(?:\r?\n|\r|$)/gim, "");
}

/** Linie um den Kopf, den postal-mime vor den Text einer Mail im Text setzt, und was dazwischen stehen kann */
const RULE = /^-{10,}\r?$/;
const HEAD_LINE = /^(?:(?:From|Subject|Date|To|Cc|Bcc):| )/;
const HTML_BLOCK =
  /<div class="postal-email-header-key">Bcc<\/div><div class="postal-email-header-value">[\s\S]*?<\/div>/g;

/** Die Zeilen „Bcc:“ samt Fortsetzung zwischen zwei Linien. Zeilenweise: ein Ausdruck darüber probiert zu viel durch */
function bccLines(lines: string[]): Set<number> {
  const edges = lines.flatMap((line, i) => (HEAD_LINE.test(line) ? [] : [i]));
  const found = new Set<number>();
  for (const [k, start] of edges.entries()) {
    const end = edges[k + 1];
    if (end === undefined || !RULE.test(lines[start]!) || !RULE.test(lines[end]!)) continue;
    const at = { bcc: false };
    for (const [i, line] of lines.slice(start + 1, end).entries()) {
      if (!line.startsWith(" ")) at.bcc = line.startsWith("Bcc:");
      if (at.bcc) found.add(start + 1 + i);
    }
  }
  return found;
}

/**
 * Der Text einer Mail (postal-mime) ohne die Blindkopien einer Mail, die ohne eigene Datei im Text weitergeleitet ist.
 * Neue Mails kommen so ins Archiv; der Text älterer steht versiegelt in mails.text. Ihn gibt mailZuDokument (import.ts)
 * bereinigt heraus, und in Abfragen steht statt mails.text immer belegt_mail_text(text), das genauso rechnet
 */
export function withoutForwardedBcc(text: string): string {
  if (!text.includes("Bcc")) return text;
  const lines = text.split("\n");
  const drop = bccLines(lines);
  return (drop.size ? lines.filter((_, i) => !drop.has(i)).join("\n") : text).replace(HTML_BLOCK, "");
}
