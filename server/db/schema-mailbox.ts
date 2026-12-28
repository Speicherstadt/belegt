import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { documentsTable, mailboxSourcesTable } from "./schema.ts";

/*
 * Aktionen im Postfach nach dem Abholen (server/mail/actions.ts, docs/mail-aktionen.md#nach-dem-abholen). Vorbild ist
 * Paperless-ngx (src/paperless_mail/mail.py): Die Aktion läuft erst, wenn die Mail aufgenommen ist, und jede Mail wird
 * mit Ordner, UID und UIDVALIDITY festgehalten, damit nichts doppelt geschieht.
 */

/**
 * Eine abgeholte Mail, an der noch eine Aktion aussteht oder ausstand. Eingetragen erst, nachdem die Mail im Archiv liegt
 * (Transaktion festgeschrieben); IMAP über Ordner, UIDVALIDITY und UID, JMAP über die Email-ID. Im Audit-Log.
 */
export const mailboxMessagesTable = pgTable(
  "postfach_mails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quelleId: uuid("quelle_id")
      .notNull()
      .references(() => mailboxSourcesTable.id),
    dokumentId: uuid("dokument_id")
      .notNull()
      .references(() => documentsTable.id),
    sha256: text("sha256").notNull(),
    /** Ordner beim Abholen; ändert sich der Ordner der Quelle, gilt die UID weiter für diesen */
    ordner: text("ordner").notNull(),
    uidValidity: bigint("uid_validity", { mode: "number" }),
    uid: bigint("uid", { mode: "number" }),
    jmapId: text("jmap_id"),
    /** Eingang des Dokuments im Archiv; ab hier zählt die Wartezeit vor dem Löschen */
    archiviertAm: timestamp("archiviert_am", { withTimezone: true }).notNull(),
    erstelltAm: timestamp("erstellt_am", { withTimezone: true }).notNull().defaultNow(),
    /** offen, erledigt, entfallen (Mail nicht mehr da, Aktion abgeschaltet) oder fehlgeschlagen (Versuche aufgebraucht) */
    status: text("status", { enum: ["offen", "erledigt", "entfallen", "fehlgeschlagen"] })
      .notNull()
      .default("offen"),
    versuche: integer("versuche").notNull().default(0),
    naechsterVersuch: timestamp("naechster_versuch", { withTimezone: true }).notNull().defaultNow(),
    letzterFehler: text("letzter_fehler"),
  },
  (t) => [
    check("postfach_mails_status", sql`${t.status} in ('offen', 'erledigt', 'entfallen', 'fehlgeschlagen')`),
    check(
      "postfach_mails_adresse",
      sql`(${t.uid} is not null and ${t.uidValidity} is not null) or ${t.jmapId} is not null`,
    ),
    uniqueIndex("postfach_mails_imap").on(t.quelleId, t.ordner, t.uidValidity, t.uid),
    uniqueIndex("postfach_mails_jmap").on(t.quelleId, t.jmapId),
    index("postfach_mails_offen").on(t.quelleId, t.status, t.naechsterVersuch),
  ],
);

/**
 * Protokoll jeder Aktion im Postfach: was mit welcher Mail geschah, wann und mit welchem Ergebnis. Wächst nur an
 * (Trigger belegt_append_only) und steht im Audit-Log.
 */
export const mailboxActionsTable = pgTable(
  "postfach_aktionen",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postfachMailId: uuid("postfach_mail_id")
      .notNull()
      .references(() => mailboxMessagesTable.id),
    quelleId: uuid("quelle_id")
      .notNull()
      .references(() => mailboxSourcesTable.id),
    dokumentId: uuid("dokument_id")
      .notNull()
      .references(() => documentsTable.id),
    aktion: text("aktion", { enum: ["keine", "gelesen", "markieren", "verschieben", "loeschen"] }).notNull(),
    ziel: text("ziel"),
    ordner: text("ordner").notNull(),
    uidValidity: bigint("uid_validity", { mode: "number" }),
    uid: bigint("uid", { mode: "number" }),
    jmapId: text("jmap_id"),
    /** ausgefuehrt, entfallen (nichts zu tun) oder fehler (wird begrenzt wiederholt) */
    ergebnis: text("ergebnis", { enum: ["ausgefuehrt", "entfallen", "fehler"] }).notNull(),
    meldung: text("meldung"),
    zeit: timestamp("zeit", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("postfach_aktionen_aktion", sql`${t.aktion} in ('keine', 'gelesen', 'markieren', 'verschieben', 'loeschen')`),
    check("postfach_aktionen_ergebnis", sql`${t.ergebnis} in ('ausgefuehrt', 'entfallen', 'fehler')`),
    index("postfach_aktionen_quelle").on(t.quelleId, t.zeit),
  ],
);

/**
 * Warteschlange für Postfächer mit festen Kennungen (server/mail/mail-queue.ts): bei Google Workspace die geholten und die
 * übrigen, bei JMAP nur, was noch fehlt; gmail_id ist dann die Email-ID. Kein Audit-Log, nur Kennungen
 */
export const gmailMessages = pgTable(
  "quellen_gmail_mails",
  {
    quelleId: uuid("quelle_id")
      .notNull()
      .references(() => mailboxSourcesTable.id, { onDelete: "cascade" }),
    gmailId: text("gmail_id").notNull(),
    geholt: boolean("geholt").notNull().default(false),
    /** Vor dem Inhalt die Labels nachsehen */
    pruefen: boolean("pruefen").notNull(),
    /** So oft kam sie nicht an */
    versuche: integer("versuche").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.quelleId, t.gmailId] }),
    index("quellen_gmail_mails_offen").on(t.quelleId, t.versuche).where(sql`not ${t.geholt}`),
  ],
);

/**
 * Mails, die ein IMAP-Server nicht herausgab oder die der Abruf übersprang (server/mail/missing-imap.ts), auch bei
 * Microsoft 365. Kein Audit-Log, nur UIDs
 */
export const missingImapMails = pgTable(
  "quellen_imap_fehlende",
  {
    quelleId: uuid("quelle_id")
      .notNull()
      .references(() => mailboxSourcesTable.id, { onDelete: "cascade" }),
    ordner: text("ordner").notNull(),
    /** Für den Schlüssel: Ein langer Pfad passt in keinen Index */
    ordnerHash: text("ordner_hash").notNull().generatedAlwaysAs(sql`md5(ordner)`),
    uidValidity: bigint("uid_validity", { mode: "number" }).notNull(),
    uid: bigint("uid", { mode: "number" }).notNull(),
    /** So oft kam sie nicht an; 0: noch nicht einzeln versucht */
    versuche: integer("versuche").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.quelleId, t.ordnerHash, t.uidValidity, t.uid] })],
);
