import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { DeliveryOrigin } from "../../shared/api/documents.ts";
import { dokumente } from "./schema.ts";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * Der Text einer Mail, weder versiegelt noch im Audit-Log, damit er mit der bestätigten Löschung ganz verschwindet. In
 * der versiegelten Zeile in mails steht seine Prüfsumme. Schreiben und Löschen geschieht nur durch Trigger
 * (drizzle/0075_mail_texts.sql), die App liest. Mails aus der Zeit davor haben ihren Text in mails.text.
 */
export const mailTexts = pgTable(
  "mail_texts",
  {
    dokumentId: uuid("dokument_id")
      .primaryKey()
      .references(() => dokumente.id),
    text: text("text").notNull(),
    /** Geht in die Prüfsumme ein und mit dem Text verloren: Ohne ihn ließe sich ein kurzer Text durch Probieren erraten */
    salt: bytea("salt").notNull(),
  },
  (t) => [check("mail_texts_salt", sql`octet_length(${t.salt}) = 32`)],
);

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

/**
 * Archivierte Mails, die der Inhaber in ein Postfach zurückgelegt hat (server/mail/return-mail.ts): je Versuch eine Zeile,
 * angelegt, bevor etwas ins Postfach geht. Ab beendet_am fest (Trigger). Daran erkennt der Abruf die Mail wieder, und die
 * Aktionen nach dem Abholen lassen sie in Ruhe. Host und Benutzer stehen selbst da, damit eine Quelle sich ändern und
 * entfernen lässt.
 */
export const returnedMails = pgTable(
  "zurueckgelegte_mails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dokumentId: uuid("dokument_id")
      .notNull()
      .references(() => dokumente.id),
    host: text("host").notNull(),
    benutzer: text("benutzer").notNull(),
    /** Pfad zum Anzeigen */
    ordner: text("ordner").notNull(),
    /** Hash der Mail, die ins Postfach geht: das Original oder die Mail aus einem Journalbericht */
    sha256: text("sha256").notNull(),
    /**
     * Geprüfter Hash der Mail, wie das Postfach sie danach liefert: Exchange speichert Mails in einem eigenen Format.
     * null: nicht sicher bekannt; dann stehen auch uid und jmapId nicht da
     */
    sha256Postfach: text("sha256_postfach"),
    uidValidity: bigint("uid_validity", { mode: "number" }),
    uid: bigint("uid", { mode: "number" }),
    jmapId: text("jmap_id"),
    /** vorhanden: Sie lag schon im Ordner, Belegt hat nichts abgelegt */
    ergebnis: text("ergebnis", { enum: ["laeuft", "abgelegt", "vorhanden", "fehler"] })
      .notNull()
      .default("laeuft"),
    meldung: text("meldung"),
    /** Das Original nennt Blindkopien oder ist unklar, und die Person hat das Zurücklegen trotzdem bestätigt */
    blindkopienBestaetigt: boolean("blindkopien_bestaetigt").notNull().default(false),
    begonnenAm: timestamp("begonnen_am", { withTimezone: true }).notNull().defaultNow(),
    beendetAm: timestamp("beendet_am", { withTimezone: true }),
  },
  (t) => [
    check("zurueckgelegte_mails_ergebnis", sql`${t.ergebnis} in ('laeuft', 'abgelegt', 'vorhanden', 'fehler')`),
    check("zurueckgelegte_mails_beendet", sql`(${t.ergebnis} = 'laeuft') = (${t.beendetAm} is null)`),
    // Je Mail höchstens ein Vorgang zugleich: Ein zweiter Klick legte sie sonst doppelt ab
    uniqueIndex("zurueckgelegte_mails_laeuft").on(t.dokumentId).where(sql`${t.beendetAm} is null`),
    index("zurueckgelegte_mails_dokument").on(t.dokumentId),
    index("zurueckgelegte_mails_sha256").on(t.sha256),
    index("zurueckgelegte_mails_sha256_postfach").on(t.sha256Postfach),
    index("zurueckgelegte_mails_uid").on(t.uid),
    index("zurueckgelegte_mails_jmap").on(t.jmapId),
  ],
);

/** Laufende Vorgänge des Zurücklegens mit Lebenszeichen (server/mail/return-lock.ts); kein Protokoll */
export const returnLocks = pgTable("zuruecklegen_sperren", {
  dokumentId: uuid("dokument_id")
    .primaryKey()
    .references(() => dokumente.id),
  inhaber: uuid("inhaber").notNull(),
  seit: timestamp("seit", { withTimezone: true }).notNull().defaultNow(),
});
