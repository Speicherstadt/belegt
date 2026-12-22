import type { QuelleOhneGeheimnis } from "../mail/abruf.ts";

/* Aktionen im Postfach nach dem Abholen für die Verfahrensdokumentation (server/mail/aktionen.ts) */

const formatDateTime = (d: Date) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(d);

/** Wartezeit, Sperre und Bestätigung beim Löschen oder Verschieben in einen Papierkorb */
const describeDeletion = (source: QuelleOhneGeheimnis) =>
  `frühestens ${source.loeschenWarteStunden === 1 ? "1 Stunde" : `${source.loeschenWarteStunden} Stunden`} nach der Archivierung${source.loeschenNachSperre ? " und erst mit Sperre im Bucket" : ""}; ausdrücklich bestätigt von ${source.loeschenBestaetigtVon ?? "?"} am ${source.loeschenBestaetigtAm ? formatDateTime(source.loeschenBestaetigtAm) : "?"}`;

/** Die Aktion eines Postfachs in Worten; bei Löschen mit Wartezeit, Sperre und Bestätigung */
export function describeMailboxAction(source: QuelleOhneGeheimnis): string {
  if (source.aktion === "gelesen") return "als gelesen markieren";
  if (source.aktion === "markieren") return "markieren (Flagge)";
  if (source.aktion === "verschieben" && source.aktionZielPapierkorb)
    return `in den Papierkorb „${source.aktionZielPfad ?? source.aktionZiel}“ verschieben, wie Löschen ${describeDeletion(source)}`;
  if (source.aktion === "verschieben")
    return `in den Ordner „${source.aktionZielPfad ?? source.aktionZiel}“ verschieben`;
  if (source.aktion === "loeschen") return `löschen, ${describeDeletion(source)}`;
  return "keine Aktion, nur lesend";
}

/** Absatz zur Erfassung: wie Aktionen im Postfach abgesichert sind, nur wenn eine eingestellt ist */
export function describeMailboxActions(sources: QuelleOhneGeheimnis[]): string {
  if (sources.every((source) => source.aktion === "keine"))
    return "Belegt ruft die Postfächer nur lesend ab; es markiert, verschiebt und löscht dort nichts.";
  return [
    "Für einzelne Postfächer ist eine Aktion nach dem Abholen eingestellt (Liste unten). Sie läuft erst, wenn die Mail vollständig archiviert ist: Die Datenbank hat die Aufnahme festgeschrieben, und vor jeder Aktion liest Belegt das Original aus dem Speicher und vergleicht seinen SHA-256.",
    sources.some(
      (source) => source.aktion === "loeschen" || (source.aktion === "verschieben" && source.aktionZielPapierkorb),
    )
      ? "Löschen im Postfach, auch Verschieben in einen Papierkorb, muss der Inhaber ausdrücklich bestätigen; es geschieht frühestens nach der eingestellten Wartezeit ab der Archivierung, damit eine Sicherung des Archivs dazwischen liegt, und nur, wenn die Mail im Postfach Byte für Byte dem Original im Archiv gleicht."
      : "",
    "Jede Aktion steht mit Mail, Postfach, Ordner, UID oder Email-ID, Zeit und Ergebnis in einem Protokoll, das nur anwächst; Fehler werden festgehalten und höchstens fünfmal wiederholt.",
  ]
    .filter(Boolean)
    .join(" ");
}
