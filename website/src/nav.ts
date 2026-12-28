import { type Nav, titles as titlesOf } from "@speicherstadt/docs";
import { LANGUAGES } from "./site.ts";

/**
 * Die Seitenleiste: Datei ohne .md, dann ihr Name, auch Titel der Seite ohne eigenes `title:`. Eine neue Seite in docs/
 * kommt hier dazu.
 */
export const nav: Nav = [
  ["index", "Start"],
  ["ueberblick", "Dokumentation"],
  {
    label: "Aufsetzen und betreiben",
    items: [
      ["betrieb", "Installieren"],
      ["sicherung", "Sichern und Wiederherstellen"],
      ["update", "Aktualisieren"],
      ["dienste", "Zusatzdienste"],
      ["zuhause", "Zu Hause betreiben"],
      ["stoerungen", "Wenn etwas nicht klappt"],
      {
        label: "Weitere Einstellungen",
        collapsed: true,
        items: [
          ["benachrichtigungen", "Benachrichtigungen"],
          ["s3", "S3 mit Object Lock"],
          ["netz", "Netze und Volumes"],
          ["absicherung", "Absicherung"],
          ["einbetten", "Anmelden über einen Anbieter"],
          ["gehostet", "Gehostet oder mit Partner"],
        ],
      },
    ],
  },
  {
    label: "Erfassen",
    items: [
      ["eingang", "Dokumente und Mails"],
      ["postfaecher", "Postfächer"],
      ["firmenpostfaecher", "Firmenpostfächer"],
      ["smtp-journal", "SMTP-Journal"],
      ["mail-aktionen", "Nach dem Abholen"],
      ["scannen", "Scannen"],
      ["umzug", "Von Paperless-ngx zu Belegt"],
    ],
  },
  {
    label: "Arbeiten",
    items: [
      ["einordnen", "Eingang einordnen"],
      ["ordnung", "Tags und Felder"],
      ["suche", "Suchen und filtern"],
      ["dokument", "Das Dokument"],
      ["e-rechnungen", "E-Rechnungen"],
      ["workflows", "Workflows"],
      ["teilen", "Teilen per Link"],
    ],
  },
  {
    label: "Fristen, Zugänge, Prüfung",
    items: [
      ["fristen", "Fristen und Löschen"],
      ["zugaenge", "Zugänge"],
      ["anmeldung", "Anmeldung absichern"],
      ["mitarbeiter-mails", "Mails und Mitarbeiter"],
      ["pruefung", "Prüfung, Z1 und Z3"],
      ["zugriffsprotokoll", "Zugriffsprotokoll"],
      ["verfahrensdoku", "Verfahrensdokumentation"],
    ],
  },
  {
    label: "Schnittstellen",
    items: [
      ["schnittstelle", "Programme, Webhooks, MCP"],
      ["api", "REST-API"],
    ],
  },
  {
    label: "Hintergrund und Entwicklung",
    collapsed: true,
    items: [
      ["glossar", "Glossar"],
      ["testat", "Unterlagen für ein Testat"],
      ["architektur", "Architektur"],
      ["entwicklung", "Entwicklung"],
      ["mitwirken", "Mitwirken"],
      ["bezeichner", "Bezeichner im Code"],
    ],
  },
];

export const titles = titlesOf(nav, Object.keys(LANGUAGES));
