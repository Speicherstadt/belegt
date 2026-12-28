import { type Nav, titles as titlesOf } from "@speicherstadt/docs";
import { LANGUAGES } from "./site.ts";

/**
 * Die Seitenleiste: Datei ohne .md, dann ihr Name, auch Titel der Seite ohne eigenes `title:`. Eine neue Seite in docs/
 * kommt hier dazu.
 */
export const nav: Nav = [
  ["index", "Start"],
  ["ueberblick", "Alle Funktionen"],
  {
    label: "Betrieb",
    items: [
      ["betrieb", "Installation und Betrieb"],
      ["zuhause", "Zu Hause betreiben"],
      ["einbetten", "Anmelden über einen Anbieter, Einbetten"],
      ["gehostet", "Gehostet oder mit Partner"],
    ],
  },
  {
    label: "Arbeiten mit Belegt",
    items: [
      ["eingang", "Eingang, Mails und Suche"],
      ["scannen", "Scannen"],
      ["umzug", "Von Paperless-ngx zu Belegt"],
      ["ordnung", "Korrespondenten, Tags, Typen und Felder"],
      ["workflows", "Workflows"],
      ["dokument", "Dokument, Seiten und Notizen"],
      ["fristen", "Fristen und Löschen"],
      ["teilen", "Teilen per Link"],
      ["zugaenge", "Zugänge und Mitarbeiter"],
      ["pruefung", "Prüfung, Z1 und Z3"],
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
    label: "Hintergrund",
    items: [
      ["glossar", "Glossar"],
      ["testat", "Unterlagen für ein Testat"],
      ["bezeichner", "Bezeichner im Code"],
      ["entwicklung", "Entwicklung"],
      ["mitwirken", "Mitwirken"],
      ["plan", "Plan"],
    ],
  },
];

export const titles = titlesOf(nav, Object.keys(LANGUAGES));
