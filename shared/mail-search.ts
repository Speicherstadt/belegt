/*
 * Mails nach ihrem Kopf suchen: der Filter „Mail“ im Archiv und dieselben Angaben als Kürzel im Suchfeld (von:, an:,
 * betreff:, anhang:ja, englisch from:, to:, subject:, attachment:yes). Der Server liest die Kürzel aus der Suche und
 * legt sie zum Filter (server/dokumente/dokumente.ts); danach gibt es nur noch einen Weg.
 */

/** Alle Angaben gelten zusammen, auch mehrere derselben Art */
export interface MailFilter {
  from: string[];
  /** „An“ und „Cc“ */
  to: string[];
  subject: string[];
  /** Nur Mails mit Anhang; eingebettete Bilder zählen nicht */
  attachment: boolean;
}

/** Längste Angabe je Feld, wie bei der Suche */
export const MAIL_FILTER_MAX = 500;

/** So viele verschiedene Angaben je Suche, Kürzel und Filter zusammen: Jede ist eine eigene Bedingung in Postgres */
export const MAIL_FILTERS_PER_SEARCH = 10;

/** code der Antwort 400, wenn es mehr sind */
export const TOO_MANY_MAIL_FILTERS = "too_many_mail_filters";

const SHORTCUTS: Record<string, keyof MailFilter> = {
  von: "from",
  from: "from",
  an: "to",
  to: "to",
  betreff: "subject",
  subject: "subject",
  anhang: "attachment",
  attachment: "attachment",
};

/**
 * Ein Stück der Suche: name:wert (Wert mit Leerzeichen in Anführungszeichen), eine Wortgruppe oder ein Wort. Wortgruppen
 * sind eigene Stücke, damit „von:“ darin Text bleibt. Anführungszeichen gerade oder typografisch; ein fehlendes zweites
 * gilt als am Ende gesetzt
 */
const PART = /(\p{L}+):(?:"([^"]*)"?|[„“]([^“”]*)[“”]?|([^\s"]+))\s*|-?(?:"[^"]*"?|[„“][^“”]*[“”]?)|\S+/gu;

/** Trennt die Kürzel vom übrigen Suchtext; Unbekanntes und Kürzel ohne brauchbaren Wert bleiben Text */
export function parseMailSearch(search: string): { text: string; mail: MailFilter } {
  const mail: MailFilter = { from: [], to: [], subject: [], attachment: false };
  const rest = search.replace(PART, (part: string, name?: string, quoted?: string, curly?: string, word?: string) => {
    const field = SHORTCUTS[name?.toLowerCase() ?? ""];
    const value = (quoted ?? curly ?? word ?? "").trim();
    if (!field || !value) return part;
    if (field !== "attachment") mail[field].push(value);
    else if (/^(ja|yes)$/i.test(value)) mail.attachment = true;
    else return part;
    return "";
  });
  return { text: rest === search ? search : rest.trim(), mail };
}
