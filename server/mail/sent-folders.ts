import { specialUse } from "imapflow/lib/special-use.js";

/** Ein Ordner aus der Liste von imapflow; parent sind die Namen der Ordner darüber */
export type ListedFolder = { path: string; name: string; parent: string[]; flags: Set<string> };

/**
 * Die Ordner für Gesendetes. Kennzeichnet der Server sie (SPECIAL-USE, RFC 6154), gelten nur die. Exchange tut das nicht;
 * dann entscheidet der Name, mit der Tabelle von imapflow (viele Sprachen), auf der obersten Ebene, auf der einer passt.
 * Es können mehrere sein: Neben „Gesendete Elemente“ von Outlook legen andere Mailprogramme etwa „Sent“ an, und in beiden
 * liegt Gesendetes. imapflow selbst nennt davon nur den alphabetisch ersten.
 */
export function sentFolders(liste: ListedFolder[]): Set<string> {
  const treffer = liste
    .filter((o) => !o.flags.has("\\Noselect") && !o.flags.has("\\NonExistent"))
    .map((o) => ({ o, ...specialUse(true, o) }))
    .filter((t) => t.flag === "\\Sent");
  const gekennzeichnet = treffer.filter((t) => t.source === "extension");
  const ebene = Math.min(...treffer.map((t) => t.o.parent.length));
  const wahl = gekennzeichnet.length ? gekennzeichnet : treffer.filter((t) => t.o.parent.length === ebene);
  return new Set(wahl.map((t) => t.o.path));
}
