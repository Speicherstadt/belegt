import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { DeliveryOrigin } from "../../shared/api/documents.ts";
import { dokumente } from "./schema.ts";

/**
 * Zustellung einer Mail über das SMTP-Journal: Absender und Empfänger aus dem SMTP-Umschlag, nicht aus den Kopfzeilen,
 * also auch BCC. Dieselbe Mail mit anderem Umschlag ist eine weitere Zeile an demselben Dokument (server/mail/deliveries.ts).
 * Versiegelt ab dem Einfügen. BCC ist vertraulich: Mitarbeiter und API-Tokens bekommen diese Angaben nie
 * (docs/zugaenge.md).
 */
export const mailDeliveries = pgTable(
  "mail_zustellungen",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Das Dokument der Mail */
    dokumentId: uuid("dokument_id")
      .notNull()
      .references(() => dokumente.id),
    /** Absender aus MAIL FROM; leer beim leeren Absender „<>“ einer Unzustellbarkeitsmeldung (RFC 5321, 4.5.5) */
    umschlagVon: text("umschlag_von").notNull(),
    /** Empfänger aus RCPT TO, jeder einmal, sortiert: Ihre Reihenfolge sagt nichts aus */
    umschlagAn: text("umschlag_an").array().notNull(),
    /**
     * Woher die Angaben sind: aus dem SMTP-Umschlag (umschlag), aus dem Text eines Journalberichts von Exchange
     * (journalbericht), oder aus dem Umschlag eines Berichts, den Belegt nicht lesen konnte (unlesbarer_bericht)
     */
    herkunft: text("herkunft").$type<DeliveryOrigin>().notNull().default("umschlag"),
    zugestelltAm: timestamp("zugestellt_am", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("mail_zustellungen_empfaenger", sql`cardinality(${t.umschlagAn}) > 0`),
    check("mail_zustellungen_herkunft", sql`${t.herkunft} in ('umschlag', 'journalbericht', 'unlesbarer_bericht')`),
    index("mail_zustellungen_dokument").on(t.dokumentId, t.zugestelltAm),
  ],
);
