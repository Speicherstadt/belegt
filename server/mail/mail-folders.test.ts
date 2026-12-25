import { describe, expect, it } from "vitest";
import { mailFolders } from "./mail-folders.ts";

const ordner = (path: string, ...flags: string[]) => {
  const parent = path.split("/");
  return { path, name: parent.pop()!, parent, flags: new Set(flags) };
};
const ausgenommen = (...pfade: string[]) =>
  mailFolders(pfade.map((p) => ordner(p)))
    .filter((o) => o.ausgenommen)
    .map((o) => o.pfad);

describe("Ordner eines Postfachs, die Belegt abruft", () => {
  it.each([
    ["Deutsch", ["Entwürfe", "Gelöschte Elemente", "Junk-E-Mail", "Postausgang", "Kalender", "Kontakte", "Aufgaben"]],
    ["Englisch", ["Drafts", "Deleted Items", "Junk Email", "Outbox", "Calendar", "Contacts", "Tasks", "Notes"]],
    ["Französisch", ["Brouillons", "Éléments supprimés", "Courrier indésirable", "Boîte d'envoi", "Tâches"]],
    ["Italienisch", ["Bozze", "Posta eliminata", "Posta indesiderata", "Posta in uscita", "Attività", "Note"]],
    ["Polnisch", ["Wersje robocze", "Elementy usunięte", "Wiadomości-śmieci", "Skrzynka nadawcza", "Zadania"]],
  ])("nimmt auf %s aus, was keine archivierten Mails sind", (_sprache, namen) => {
    expect(ausgenommen("INBOX", ...namen)).toEqual(namen);
  });

  it("nimmt Unterordner mit aus und zählt eigene Ordner, Archiv und Gesendetes mit", () => {
    expect(ausgenommen("Gelöschte Elemente", "Gelöschte Elemente/Alt", "Gelöschte Elemente/Alt/2020")).toHaveLength(3);
    expect(
      ausgenommen("INBOX", "INBOX/Rechnungen", "Kunden", "Kunden/Muster", "Gesendete Elemente", "Archiv", "Notizen A"),
    ).toEqual([]);
  });

  it("ruft im Zweifel ab: Namen zählen nur auf der obersten Ebene", () => {
    expect(ausgenommen("INBOX/Entwürfe", "Projekt/Notizen", "Projekt/Kalender")).toEqual([]);
  });

  it("glaubt dem Server auf jeder Ebene, auch wenn der Name anders klingt", () => {
    const liste = [
      ordner("INBOX"),
      ordner("INBOX/Weg", "\\Trash"),
      ordner("INBOX/Weg/Alt"),
      ordner("Notizen", "\\Sent"),
    ];
    expect(
      mailFolders(liste)
        .filter((o) => o.ausgenommen)
        .map((o) => o.pfad),
    ).toEqual(["INBOX/Weg", "INBOX/Weg/Alt"]);
  });

  it("stellt den Posteingang voran und lässt Ordner weg, die keine Mails enthalten können", () => {
    const liste = [ordner("Alt", "\\Noselect"), ordner("Alt/Kunden"), ordner("INBOX")];
    expect(mailFolders(liste).map((o) => o.pfad)).toEqual(["INBOX", "Alt/Kunden"]);
  });
});
