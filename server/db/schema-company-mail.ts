import { sql } from "drizzle-orm";
import { boolean, check, customType, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * Zugang als Anwendung zu den Postfächern der ganzen Firma, einer je Anbieter (server/mail/company-access.ts). Das
 * Geheimnis der App (bei Google der Schlüssel des Dienstkontos samt Konto für die Liste) liegt nur verschlüsselt in ciphertext (server/crypto.ts), das Audit-Log lässt die Spalte aus.
 */
export const companyAccess = pgTable(
  "firmenzugaenge",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    anbieter: text("anbieter", { enum: ["microsoft", "google"] })
      .notNull()
      .unique(),
    /** Microsoft: ID oder Domain des Mandanten; Google: Domain des Kontos, mit dem Belegt die Liste liest */
    mandant: text("mandant").notNull(),
    /** Microsoft: Anwendungs-ID; Google: Client-ID des Dienstkontos */
    clientId: text("client_id").notNull(),
    ciphertext: bytea("ciphertext").notNull(),
    erstelltAm: timestamp("erstellt_am", { withTimezone: true }).notNull().defaultNow(),
    /** Letzter erfolgreicher Abgleich der Liste; einmal am Tag im Worker */
    abgeglichenAm: timestamp("abgeglichen_am", { withTimezone: true }).notNull().defaultNow(),
    letzterFehler: text("letzter_fehler"),
  },
  (t) => [check("firmenzugaenge_anbieter", sql`${t.anbieter} in ('microsoft', 'google')`)],
);

/**
 * Ein Postfach aus der Liste des Anbieters. Abgerufen wird es erst, wenn der Inhaber es wählt: Dann verweisen Quellen
 * darauf (quellen.firmenpostfach_id), eine je Ordner. Kennung, Name und Adresse lässt das Audit-Log aus, das nichts vergisst:
 * Die Liste nennt auch Personen, deren Postfach nie archiviert wird.
 */
export const companyMailboxes = pgTable(
  "firmenpostfaecher",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    zugangId: uuid("zugang_id")
      .notNull()
      .references(() => companyAccess.id, { onDelete: "cascade" }),
    /** Kennung beim Anbieter; bleibt, wenn sich Name oder Adresse ändern */
    externeId: text("externe_id").notNull(),
    adresse: text("adresse").notNull(),
    name: text("name").notNull(),
    gefundenAm: timestamp("gefunden_am", { withTimezone: true }).notNull().defaultNow(),
    /** Fehlt seit diesem Abgleich in der Liste des Anbieters */
    verschwundenAm: timestamp("verschwunden_am", { withTimezone: true }),
    /** false: Der Inhaber hat noch nicht darauf reagiert, dass es dazukam oder verschwand */
    gesehen: boolean("gesehen").notNull(),
  },
  (t) => [unique("firmenpostfaecher_externe_id").on(t.zugangId, t.externeId)],
);
