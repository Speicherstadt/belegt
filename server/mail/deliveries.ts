import { and, asc, eq, ne } from "drizzle-orm";
import type { DeliveryOrigin, MailDelivery, MailView } from "../../shared/api/documents.ts";
import type { Angemeldet } from "../auth.ts";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { mailDeliveries } from "../db/schema.ts";

/** Der SMTP-Umschlag einer Zustellung; sender ist leer beim leeren Absender „<>“ */
export interface Envelope {
  sender: string;
  recipients: string[];
}

export interface Delivery extends Envelope {
  origin: DeliveryOrigin;
}

/**
 * Hält eine Zustellung an der Mail fest. Dieselbe mit gleichem Absender und gleichen Empfängern, etwa nach einem
 * SMTP-Retry, legt nichts Neues an. Der Aufrufer hält die Sperre des Hashs der Mail (hashSperren), sonst sähen
 * gleichzeitige Zustellungen einander nicht.
 */
export async function recordDelivery(tx: Tx, dokumentId: string, delivery: Delivery): Promise<void> {
  const values = {
    dokumentId,
    umschlagVon: delivery.sender,
    umschlagAn: [...new Set(delivery.recipients)].sort(),
    herkunft: delivery.origin,
  };
  const known = await tx
    .select({ id: mailDeliveries.id })
    .from(mailDeliveries)
    .where(
      and(
        eq(mailDeliveries.dokumentId, dokumentId),
        eq(mailDeliveries.umschlagVon, values.umschlagVon),
        eq(mailDeliveries.umschlagAn, values.umschlagAn),
        eq(mailDeliveries.herkunft, values.herkunft),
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

/** Ob das Original eines Dokuments ein Journalbericht ist; sein Text nennt dann auch BCC */
export async function journalReportOf(db: Datenbank | Tx, dokumentId: string): Promise<MailView["journalbericht"]> {
  const [found] = await db
    .select({ origin: mailDeliveries.herkunft })
    .from(mailDeliveries)
    .where(and(eq(mailDeliveries.dokumentId, dokumentId), ne(mailDeliveries.herkunft, "umschlag")))
    .limit(1);
  return found && found.origin !== "umschlag" ? found.origin : null;
}

/** Wer Umschlagempfänger nicht sehen darf, bekommt auch keinen Journalbericht als Original (docs/zugaenge.md) */
export const maySeeRecipients = (n: Pick<Angemeldet, "role" | "token">) => n.role !== "mitarbeiter" && !n.token;
