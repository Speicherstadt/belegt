import type { CompanyMailboxes } from "../../shared/api/operations.ts";
import { countLabel } from "../../shared/count.ts";
import type { Database } from "../db/client.ts";
import { loadCompanyMailboxes } from "../mail/company-access.ts";
import { COMPANY_PROVIDERS, type CompanyProvider } from "../mail/company-providers.ts";
import { OAUTH_PROVIDERS } from "../mail/oauth.ts";
import { type PublicMailboxSource, listMailboxSources as quellenListen } from "../mail/polling.ts";

/* Postfächer in der Verfahrensdokumentation: Abruf, Aktionen nach dem Abholen (server/mail/actions.ts), Firmenzugang */

const formatDateTime = (d: Date) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(d);

/** Wartezeit, Sperre und Bestätigung beim Löschen oder Verschieben in einen Papierkorb */
const describeDeletion = (source: PublicMailboxSource) =>
  `frühestens ${source.loeschenWarteStunden === 1 ? "1 Stunde" : `${source.loeschenWarteStunden} Stunden`} nach der Archivierung${source.loeschenNachSperre ? " und erst mit Sperre im Bucket" : ""}; ausdrücklich bestätigt von ${source.loeschenBestaetigtVon ?? "?"} am ${source.loeschenBestaetigtAm ? formatDateTime(source.loeschenBestaetigtAm) : "?"}`;

/** Die Aktion eines Postfachs in Worten; bei Löschen mit Wartezeit, Sperre und Bestätigung */
function describeMailboxAction(source: PublicMailboxSource): string {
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
function describeMailboxActions(sources: PublicMailboxSource[]): string {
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

const COMPANY_TEXT: Record<CompanyProvider, { zugriff: string; umfang: string }> = {
  microsoft: {
    zugriff:
      "einem Zugang der Anwendung ab, ohne Anmeldung der einzelnen Personen; ihr Geheimnis liegt verschlüsselt (AES-256-GCM). In welche Postfächer die Anwendung darf, legt die Administration in Exchange Online je Postfach fest.",
    umfang:
      "Bei „alle Ordner“ in der Liste unten archiviert Belegt jeden Ordner mit Mails samt Unterordnern, auch später angelegte; ausgenommen sind Entwürfe, Papierkorb, Spam, Postausgang, Kalender, Kontakte, Aufgaben und Notizen mit ihren Unterordnern. Bei einem genannten Ordner archiviert Belegt nur diesen selbst, nicht seine Unterordner und nicht Ordner, in die eine Regel in Outlook Mails verschiebt. Das Online-Archiv archiviert Belegt nicht.",
  },
  google: {
    zugriff:
      "einem Dienstkonto über die Gmail API ab, ohne Anmeldung der einzelnen Personen; sein Schlüssel liegt verschlüsselt (AES-256-GCM). Die Administration hat ihm in der Admin-Konsole domainweit nur Leserechte auf Mails und auf die Nutzerliste erteilt; technisch könnte es damit jedes Postfach der Domain lesen, abgerufen werden nur die angebundenen.",
    umfang:
      "Bei „alle Ordner“ in der Liste unten archiviert Belegt jede Mail des Postfachs einmal, gleich welche Labels sie trägt; ausgenommen sind Entwürfe, Papierkorb, Spam und Chats. Bei INBOX oder SENT archiviert Belegt nur Mails, die dieses Label beim Abruf tragen.",
  },
};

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
  const { name, mandant } = COMPANY_PROVIDERS[zugang.anbieter];
  const { zugriff, umfang } = COMPANY_TEXT[zugang.anbieter];
  return [
    `Die Postfächer der Firma in ${name} (${mandant} ${zugang.mandant}) ruft Belegt mit ${zugriff}`,
    `Die Liste umfasst ${countLabel(da.length, "Postfach", "Postfächer")}; angebunden: ${angebunden} (Liste unten), nicht angebunden und nicht archiviert: ${da.length - angebunden}.`,
    umfang,
    "Belegt gleicht die Liste einmal am Tag ab und meldet neue und verschwundene Postfächer dem Inhaber; archiviert wird ein neues erst, wenn er es auswählt. Verschwindet ein Postfach, endet der Abruf, das Archivierte bleibt.",
  ].join(" ");
}

/** Absätze und Liste der Postfächer für „2. Erfassung“; ein leerer Absatz entfällt dort */
export async function describeMailboxes(
  db: Database,
  abrufMinuten: number,
): Promise<{ absaetze: string[]; liste: string[] }> {
  const [sources, firma] = await Promise.all([
    quellenListen(db),
    Promise.all(OAUTH_PROVIDERS.map((anbieter) => loadCompanyMailboxes(db, anbieter))),
  ]);
  return {
    absaetze: [
      sources.length
        ? `Postfächer werden ${abrufMinuten === 1 ? "jede Minute" : `alle ${abrufMinuten} Minuten`} abgerufen (IMAP, JMAP oder Gmail API). Die Zugangsdaten liegen verschlüsselt (AES-256-GCM).`
        : "Es ist kein Postfach für den automatischen Abruf eingerichtet.",
      sources.length ? `${describeMailboxActions(sources)} ${RETURN_PARAGRAPH}` : "",
      ...firma.map(companyMailboxParagraph),
    ],
    liste: sources.map(
      (source) =>
        `Postfach „${source.name}“: ${source.benutzer} auf ${source.host}, ${source.alleOrdner ? "alle Ordner" : `Ordner ${source.ordner}`}${source.aktiv ? "" : " (deaktiviert)"}; nach dem Abholen: ${describeMailboxAction(source)}`,
    ),
  };
}
