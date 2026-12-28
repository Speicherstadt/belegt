import type { BeschriebeneTabelle } from "@speicherstadt/gobd-kern/beschreibung";
import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { idArray } from "./z3-organization.ts";

/*
 * Mails im Datenträger: die Köpfe und je Zustellung über das SMTP-Journal die Empfänger des Umschlags. Exportieren
 * dürfen nur Inhaber, Steuerberatung und Prüfer, und nur sie sehen auch die Umschlagempfänger (docs/mitarbeiter-mails.md).
 */

const textColumns = (names: string[]) => names.map((name) => ({ name, typ: { art: "text" as const } }));

export const MAILS: BeschriebeneTabelle = {
  path: "mails.csv",
  name: "Mails",
  beschreibung:
    "Kopf der archivierten Mails; das Original steht als .eml unter dem Pfad des Dokuments. Cc „unbekannt“: archiviert, bevor Belegt es gespeichert hat",
  // Cc hinten, damit die Spalten davor in jedem Export an derselben Stelle stehen
  spalten: textColumns(["Dokument-ID", "Message-ID", "Antwort auf", "Von", "An", "Betreff", "Gesendet", "Cc"]),
};

export const DELIVERIES: BeschriebeneTabelle = {
  path: "zustellungen.csv",
  name: "Zustellungen",
  beschreibung:
    "Zustellungen über das SMTP-Journal, eine Zeile je Zustellung und Empfänger des SMTP-Umschlags, auch BCC; Absender „<>“ heißt leer. Herkunft: umschlag (SMTP-Umschlag), journalbericht (Text eines Journalberichts von Exchange), unlesbarer_bericht (Umschlag eines Berichts, den Belegt nicht lesen konnte)",
  spalten: textColumns([
    "Zustellung-ID",
    "Dokument-ID",
    "Zeitpunkt",
    "Umschlagabsender",
    "Umschlagempfänger",
    "Herkunft",
  ]),
};

/** Zeilen für mails.csv */
export async function mailRows(db: Database, ids: string[]): Promise<(string | null)[][]> {
  if (!ids.length) return [];
  const rows = await db.execute<{
    dokument_id: string;
    message_id: string | null;
    antwort_auf: string | null;
    von: string | null;
    an: string[];
    betreff: string;
    gesendet_am: Date | null;
    kopie: string[] | null;
  }>(sql`
    select dokument_id, message_id, antwort_auf, von, an, betreff, gesendet_am, kopie from mails
     where dokument_id = any(${idArray(ids)}) order by gesendet_am nulls last, dokument_id`);
  return [...rows].map((m) => [
    m.dokument_id,
    m.message_id,
    m.antwort_auf,
    m.von,
    m.an.join(", "),
    m.betreff,
    m.gesendet_am ? new Date(m.gesendet_am).toISOString() : null,
    m.kopie?.join(", ") ?? "unbekannt",
  ]);
}

/** Zeilen für zustellungen.csv */
export async function deliveryRows(db: Database, ids: string[]): Promise<string[][]> {
  if (!ids.length) return [];
  const rows = await db.execute<{
    id: string;
    dokument_id: string;
    zugestellt_am: Date;
    umschlag_von: string;
    umschlag_an: string[];
    herkunft: string;
  }>(sql`
    select id, dokument_id, zugestellt_am, umschlag_von, umschlag_an, herkunft from mail_zustellungen
     where dokument_id = any(${idArray(ids)}) order by zugestellt_am, id`);
  return [...rows].flatMap((z) =>
    z.umschlag_an.map((recipient) => [
      z.id,
      z.dokument_id,
      new Date(z.zugestellt_am).toISOString(),
      z.umschlag_von || "<>",
      recipient,
      z.herkunft,
    ]),
  );
}
