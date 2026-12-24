import { and, asc, eq } from "drizzle-orm";
import type { MailDelivery } from "../../shared/api/documents.ts";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { mailDeliveries } from "../db/schema.ts";

/** Der SMTP-Umschlag einer Zustellung; sender ist leer beim leeren Absender „<>“ */
export interface Envelope {
  sender: string;
  recipients: string[];
}

/**
 * Hält eine Zustellung an der Mail fest. Dieselbe mit gleichem Absender und gleichen Empfängern, etwa nach einem
 * SMTP-Retry, legt nichts Neues an. Der Aufrufer hält die Sperre des Hashs der Mail (hashSperren), sonst sähen
 * gleichzeitige Zustellungen einander nicht.
 */
export async function recordDelivery(tx: Tx, dokumentId: string, envelope: Envelope): Promise<void> {
  const values = {
    dokumentId,
    umschlagVon: envelope.sender,
    umschlagAn: [...new Set(envelope.recipients)].sort(),
  };
  const known = await tx
    .select({ id: mailDeliveries.id })
    .from(mailDeliveries)
    .where(
      and(
        eq(mailDeliveries.dokumentId, dokumentId),
        eq(mailDeliveries.umschlagVon, values.umschlagVon),
        eq(mailDeliveries.umschlagAn, values.umschlagAn),
      ),
    )
    .limit(1);
  if (!known.length) await tx.insert(mailDeliveries).values(values);
}

/** Die Zustellungen einer Mail, älteste zuerst; nur für Inhaber, Steuerberatung und Prüfer (server/http/mail.ts) */
export async function listDeliveries(db: Datenbank, dokumentId: string): Promise<MailDelivery[]> {
  return db
    .select()
    .from(mailDeliveries)
    .where(eq(mailDeliveries.dokumentId, dokumentId))
    .orderBy(asc(mailDeliveries.zugestelltAm), asc(mailDeliveries.id));
}
