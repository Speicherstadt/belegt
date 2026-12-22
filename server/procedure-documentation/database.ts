import { datenbankRollenText } from "@speicherstadt/gobd-kern/verfahrensdoku";
import { type Datenbankzugriff, PROBLEME } from "../db/rollen.ts";

/**
 * Datenbankrollen für die Verfahrensdokumentation (Abschnitt 4): mit welcher Anmeldung die Anwendung arbeitet und welche
 * Rechte sie je Art von Tabelle wirksam hat, gelesen aus der Datenbank, nicht aus der Konfiguration. Den Satz zur
 * Anmeldung liefert der GoBD-Kern (datenbankRollenText); er sagt nur zu, was zugriffLesen prüft (Eigentum, Superuser-
 * und Rollenrechte, Anlegen von Objekten und Triggern, Replikationsmodus).
 */
export function describeDatabasePermissions(access: Datenbankzugriff): { paragraph: string; list: string[] } {
  const coreText = datenbankRollenText({
    anmeldung: access.anmeldung,
    eingeschraenkt: access.eingeschraenkt,
    probleme: access.probleme.map((p) => PROBLEME[p]),
  });
  if (!access.eingeschraenkt) return { paragraph: coreText, list: [] };
  const describeTables = (name: string, predicate: (t: Datenbankzugriff["tabellen"][number]) => boolean) => {
    const tables = access.tabellen.filter(predicate).map((t) => t.tabelle);
    return tables.length ? [`${name} (${tables.length}): ${tables.join(", ")}`] : [];
  };
  return {
    paragraph: `${coreText} Mit dieser Anmeldung arbeiten Server, Worker und SMTP-Journal; Tabellen leeren kann sie auch nicht. Die Migrationen laufen beim Start mit der Eigentümerrolle und vergeben danach genau die Rechte, die die Liste unten je Art von Tabelle nennt.`,
    list: [
      ...describeTables("Nur lesen", (t) => t.select && !t.insert && !t.update && !t.delete),
      ...describeTables("Nur ergänzen (lesen und einfügen)", (t) => t.insert && !t.update && !t.delete),
      ...describeTables("Fortschreiben nur über Trigger (lesen und ändern)", (t) => t.update && !t.insert && !t.delete),
      ...describeTables(
        "Lesen und schreiben, Sperren prüfen die Trigger",
        (t) => t.select && t.insert && t.update && t.delete,
      ),
    ],
  };
}
