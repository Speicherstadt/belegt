import { sql } from "drizzle-orm";
import { boolean, check, date, index, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { documentsTable } from "./schema.ts";

/**
 * Verlängerte Aufbewahrung eines Dokuments über die Frist seiner Einordnung hinaus, etwa bis ein Vertrag endet:
 * „mindestens bis“ (bis) oder „bis auf Weiteres“ (unbefristet). Jede Änderung ist eine neue Zeile, versiegelt ab dem
 * Einfügen; es gilt die neueste, und eine Zeile ohne beides hebt die Verlängerung auf. Sie verlängert nur: Die Frist
 * der Einordnung prüft der Trigger auf loeschungen unabhängig davon (drizzle/0061_verlaengerungen.sql).
 */
export const verlaengerungen = pgTable(
  "verlaengerungen",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dokumentId: uuid("dokument_id")
      .notNull()
      .references(() => documentsTable.id),
    /** Letzter Tag der verlängerten Aufbewahrung; NULL bei „bis auf Weiteres“ und beim Aufheben */
    bis: date("bis"),
    unbefristet: boolean("unbefristet").notNull().default(false),
    /** Setzt der Trigger (Uhrzeit des Einfügens), damit die Reihenfolge nicht vom Aufrufer abhängt */
    erstelltAm: timestamp("erstellt_am", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("verlaengerungen_eins", sql`not (${t.unbefristet} and ${t.bis} is not null)`),
    index("verlaengerungen_dokument").on(t.dokumentId, t.erstelltAm),
  ],
);
