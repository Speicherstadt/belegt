import type { CompanyMailboxes } from "../../shared/api/operations.ts";
import { countLabel } from "../../shared/count.ts";
import type { Datenbank } from "../db/client.ts";
import { type QuelleOhneGeheimnis, listen as quellenListen } from "../mail/abruf.ts";
import { loadCompanyMailboxes } from "../mail/company-access.ts";

/* Postfächer in der Verfahrensdokumentation: Abruf, Aktionen nach dem Abholen (server/mail/actions.ts), Firmenzugang */

const tagUndZeit = (d: Date) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(d);

/** Wartezeit, Sperre und Bestätigung beim Löschen oder Verschieben in einen Papierkorb */
const wieLoeschen = (q: QuelleOhneGeheimnis) =>
  `frühestens ${q.loeschenWarteStunden === 1 ? "1 Stunde" : `${q.loeschenWarteStunden} Stunden`} nach der Archivierung${q.loeschenNachSperre ? " und erst mit Sperre im Bucket" : ""}; ausdrücklich bestätigt von ${q.loeschenBestaetigtVon ?? "?"} am ${q.loeschenBestaetigtAm ? tagUndZeit(q.loeschenBestaetigtAm) : "?"}`;

/** Die Aktion eines Postfachs in Worten; bei Löschen mit Wartezeit, Sperre und Bestätigung */
function postfachAktion(q: QuelleOhneGeheimnis): string {
  if (q.aktion === "gelesen") return "als gelesen markieren";
  if (q.aktion === "markieren") return "markieren (Flagge)";
  if (q.aktion === "verschieben" && q.aktionZielPapierkorb)
    return `in den Papierkorb „${q.aktionZielPfad ?? q.aktionZiel}“ verschieben, wie Löschen ${wieLoeschen(q)}`;
  if (q.aktion === "verschieben") return `in den Ordner „${q.aktionZielPfad ?? q.aktionZiel}“ verschieben`;
  if (q.aktion === "loeschen") return `löschen, ${wieLoeschen(q)}`;
  return "keine Aktion, nur lesend";
}

/** Absatz zur Erfassung: wie Aktionen im Postfach abgesichert sind, nur wenn eine eingestellt ist */
function postfachAktionenAbsatz(quellen: QuelleOhneGeheimnis[]): string {
  if (quellen.every((q) => q.aktion === "keine"))
    return "Belegt ruft die Postfächer nur lesend ab; es markiert, verschiebt und löscht dort nichts.";
  return [
    "Für einzelne Postfächer ist eine Aktion nach dem Abholen eingestellt (Liste unten). Sie läuft erst, wenn die Mail vollständig archiviert ist: Die Datenbank hat die Aufnahme festgeschrieben, und vor jeder Aktion liest Belegt das Original aus dem Speicher und vergleicht seinen SHA-256.",
    quellen.some((q) => q.aktion === "loeschen" || (q.aktion === "verschieben" && q.aktionZielPapierkorb))
      ? "Löschen im Postfach, auch Verschieben in einen Papierkorb, muss der Inhaber ausdrücklich bestätigen; es geschieht frühestens nach der eingestellten Wartezeit ab der Archivierung, damit eine Sicherung des Archivs dazwischen liegt, und nur, wenn die Mail im Postfach Byte für Byte dem Original im Archiv gleicht."
      : "",
    "Jede Aktion steht mit Mail, Postfach, Ordner, UID oder Email-ID, Zeit und Ergebnis in einem Protokoll, das nur anwächst; Fehler werden festgehalten und höchstens fünfmal wiederholt.",
  ]
    .filter(Boolean)
    .join(" ");
}

const RETURN_PARAGRAPH =
  "Einzelne archivierte Mails kann der Inhaber in ein Postfach zurücklegen. Belegt prüft vorher den SHA-256 des Originals; das Archiv ändert sich dabei nicht. Person, Mail, Postfach, Ordner, Zeit und Ergebnis stehen im Protokoll.";

/**
 * Absatz zur Erfassung, wenn die Firma ihre Postfächer gesammelt anbindet. Die angebundenen stehen mit Adresse in der
 * Liste der Quellen; von den übrigen nennt der Text nur die Zahl, denn das Dokument geht auch an Prüfer
 */
function companyMailboxParagraph({ zugang, postfaecher }: CompanyMailboxes): string {
  if (!zugang) return "";
  const da = postfaecher.filter((p) => !p.verschwundenAm);
  const angebunden = da.filter((p) => p.alleOrdner || p.ordner.length).length;
  return [
    `Die Postfächer der Firma in Microsoft 365 (Mandant ${zugang.mandant}) ruft Belegt mit einem Zugang der Anwendung ab, ohne Anmeldung der einzelnen Personen; ihr Geheimnis liegt verschlüsselt (AES-256-GCM). In welche Postfächer die Anwendung darf, legt die Administration in Exchange Online je Postfach fest.`,
    `Die Liste umfasst ${countLabel(da.length, "Postfach", "Postfächer")}; angebunden: ${angebunden} (Liste unten), nicht angebunden und nicht archiviert: ${da.length - angebunden}.`,
    "Bei „alle Ordner“ in der Liste unten archiviert Belegt jeden Ordner mit Mails samt Unterordnern, auch später angelegte; ausgenommen sind Entwürfe, Papierkorb, Spam, Postausgang, Kalender, Kontakte, Aufgaben und Notizen mit ihren Unterordnern. Bei einem genannten Ordner archiviert Belegt nur diesen selbst, nicht seine Unterordner und nicht Ordner, in die eine Regel in Outlook Mails verschiebt. Das Online-Archiv archiviert Belegt nicht.",
    "Belegt gleicht die Liste einmal am Tag ab und meldet neue und verschwundene Postfächer dem Inhaber; archiviert wird ein neues erst, wenn er es auswählt. Verschwindet ein Postfach, endet der Abruf, das Archivierte bleibt.",
  ].join(" ");
}

/** Absätze und Liste der Postfächer für „2. Erfassung“; ein leerer Absatz entfällt dort */
export async function describeMailboxes(
  db: Datenbank,
  abrufMinuten: number,
): Promise<{ absaetze: string[]; liste: string[] }> {
  const [quellen, firma] = await Promise.all([quellenListen(db), loadCompanyMailboxes(db)]);
  return {
    absaetze: [
      quellen.length
        ? `Postfächer werden ${abrufMinuten === 1 ? "jede Minute" : `alle ${abrufMinuten} Minuten`} abgerufen (IMAP oder JMAP). Die Zugangsdaten liegen verschlüsselt (AES-256-GCM).`
        : "Es ist kein Postfach für den automatischen Abruf eingerichtet.",
      quellen.length ? `${postfachAktionenAbsatz(quellen)} ${RETURN_PARAGRAPH}` : "",
      companyMailboxParagraph(firma),
    ],
    liste: quellen.map(
      (q) =>
        `Postfach „${q.name}“: ${q.benutzer} auf ${q.host}, ${q.alleOrdner ? "alle Ordner" : `Ordner ${q.ordner}`}${q.aktiv ? "" : " (deaktiviert)"}; nach dem Abholen: ${postfachAktion(q)}`,
    ),
  };
}
