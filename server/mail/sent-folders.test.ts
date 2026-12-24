import { describe, expect, it } from "vitest";
import { sentFolders } from "./sent-folders.ts";

const ordner = (path: string, ...flags: string[]) => {
  const parent = path.split("/");
  return { path, name: parent.pop()!, parent, flags: new Set(flags) };
};
const pfade = (...liste: ReturnType<typeof ordner>[]) => [...sentFolders(liste)].sort();

describe("Ordner für Gesendetes", () => {
  it.each([
    "Gesendete Elemente",
    "Sent Items",
    "Éléments envoyés",
    "Posta inviata",
    "Verzonden items",
    "Elementos enviados",
    "Elementy wysłane",
    "Gesendete Objekte",
  ])("erkennt %s ohne SPECIAL-USE am Namen", (name) => {
    expect(pfade(ordner("INBOX"), ordner(name), ordner("Entwürfe"))).toEqual([name]);
  });

  it.each([
    [["Gesendet", "Gesendete Elemente"]],
    [["Gesendete Elemente", "Sent"]],
    [["Gesendete Elemente", "Sent Messages"]],
    [["Sent", "Sent Items"]],
  ])("lässt von %j keinen aus", (namen) => {
    expect(pfade(...namen.map((n) => ordner(n)))).toEqual(namen);
  });

  it("nimmt nur die oberste Ebene, auf der es einen gibt, und keinen Ordner ohne Mails", () => {
    expect(pfade(ordner("Archiv/Gesendete Elemente"), ordner("Gesendete Elemente"))).toEqual(["Gesendete Elemente"]);
    expect(pfade(ordner("INBOX/Sent"), ordner("INBOX/Archiv/Sent"))).toEqual(["INBOX/Sent"]);
    expect(pfade(ordner("Sent", "\\Noselect"), ordner("Gesendet"))).toEqual(["Gesendet"]);
  });

  it("nimmt, was der Server selbst kennzeichnet, statt zu raten", () => {
    expect(pfade(ordner("Ausgang", "\\Sent"), ordner("Gesendet"))).toEqual(["Ausgang"]);
  });

  it("nimmt keinen Ordner, dessen Name nur mit „Gesendet“ beginnt", () => {
    expect(pfade(ordner("Gesendet an Kunden"), ordner("Sent 2023"))).toEqual([]);
  });
});
