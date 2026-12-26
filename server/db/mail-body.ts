import { type SQL, sql } from "drizzle-orm";

/**
 * SQL für den Text der Mail zu einem Dokument, die eine Stelle für Anzeige, Suche, Vorschläge und Workflows: null, wenn es
 * keine Mail oder ihre Löschung bestätigt ist (belegt_mail_bodies, drizzle/0075_mail_texts.sql). Der Text neuer Mails liegt
 * in mail_texts, der älterer in mails.text; keine der beiden Spalten sonst lesen
 */
export const mailBody = (documentId: SQL): SQL =>
  sql`(select b.text from belegt_mail_bodies() b where b.dokument_id = ${documentId})`;
