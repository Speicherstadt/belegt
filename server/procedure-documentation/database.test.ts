import { datenbankRollenText } from "@speicherstadt/gobd-kern/verfahrensdoku";
import { describe, expect, it } from "vitest";
import type { Datenbankzugriff, TabellenRechte } from "../db/rollen.ts";
import { describeDatabasePermissions } from "./database.ts";

const table = (name: string, permissions: Partial<TabellenRechte>): TabellenRechte => ({
  tabelle: name,
  select: true,
  insert: false,
  update: false,
  delete: false,
  truncate: false,
  trigger: false,
  ...permissions,
});

describe("Datenbankrollen in der Verfahrensdokumentation", () => {
  it("nennt die App-Rolle und die Tabellen je Art", () => {
    const access: Datenbankzugriff = {
      rolle: "belegt_app",
      anmeldung: "belegt_app",
      eingeschraenkt: true,
      probleme: [],
      tabellen: [
        table("sealed_tables", {}),
        table("audit_log", { insert: true }),
        table("audit_chain", { update: true }),
        table("einstellungen", { insert: true, update: true, delete: true }),
      ],
    };
    const { paragraph, list } = describeDatabasePermissions(access);
    expect(paragraph).toContain("„belegt_app“");
    // Der Satz des Kerns, dahinter was nur Belegt betrifft
    expect(
      paragraph.startsWith(datenbankRollenText({ anmeldung: "belegt_app", eingeschraenkt: true, probleme: [] })),
    ).toBe(true);
    expect(paragraph).toContain(
      "Mit dieser Anmeldung arbeiten Server, Worker und SMTP-Journal; Tabellen leeren kann sie auch nicht.",
    );
    expect(paragraph).toContain("Die Migrationen laufen beim Start mit der Eigentümerrolle");
    expect(list).toEqual([
      "Nur lesen (1): sealed_tables",
      "Nur ergänzen (lesen und einfügen) (1): audit_log",
      "Fortschreiben nur über Trigger (lesen und ändern) (1): audit_chain",
      "Lesen und schreiben, Sperren prüfen die Trigger (1): einstellungen",
    ]);
  });

  it("nennt eine Anmeldung mit zu vielen Rechten ohne Liste", () => {
    const { paragraph, list } = describeDatabasePermissions({
      rolle: "belegt",
      anmeldung: "belegt",
      eingeschraenkt: false,
      probleme: ["eigentuemer"],
      tabellen: [],
    });
    expect(paragraph).toContain("mehr Rechten als nötig");
    expect(paragraph).toContain("Die Anmeldung ist Eigentümer der Datenbank oder ihrer Tabellen.");
    expect(paragraph).toContain("Getrennte Datenbankrollen für Anwendung und Migrationen sind noch einzurichten");
    expect(list).toEqual([]);
  });
});
