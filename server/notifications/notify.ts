import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { notificationsTable, user } from "../db/schema.ts";
import { collectNotifications, type Notification, type NotificationTime } from "./occasions.ts";
import { loadNotificationSettings } from "./settings.ts";
import type { MailSender } from "./smtp.ts";

/*
 * Benachrichtigungen per Mail, im Worker (docs/benachrichtigungen.md#benachrichtigungen): sammelt die Meldungen der eingeschalteten
 * Anlässe, entprellt sie und schickt sie an Inhaber und weitere Empfänger. Jeder Versuch steht im Protokoll
 * (benachrichtigungen, nur ergänzen), mit Betreff, nie mit dem Text. Ohne SMTP-Versand (MAIL_SMTP_URL) geschieht nichts.
 */

const ACTOR = "system:benachrichtigungen";
/** Nach einem gescheiterten Versand dieselbe Meldung frühestens nach einer Stunde wieder versuchen */
const RETRY_INTERVAL_MS = 3_600_000;

export interface NotificationEnvironment {
  db: Database;
  sendMail: MailSender;
  /** Adresse von Belegt für die Links (BETTER_AUTH_URL) */
  baseUrl: string;
}

/** Inhaber (wenn eingestellt) und weitere Empfänger, ohne doppelte */
async function loadRecipients(db: Database, includeOwner: boolean, additionalRecipients: string[]): Promise<string[]> {
  const owner = includeOwner
    ? await db
        .select({ email: user.email })
        .from(user)
        .where(and(eq(user.role, "inhaber"), isNull(user.entzogenAm)))
    : [];
  return [...new Set([...owner.map((i) => i.email), ...additionalRecipients])];
}

/** Ob dieselbe Meldung im selben Zustand schon hinausging (oder vor kurzem scheiterte) */
async function alreadyNotified(db: Database, notification: Notification, now: Date): Promise<boolean> {
  const [latest] = await db
    .select({ sentAt: notificationsTable.gesendetAm, ok: notificationsTable.ok })
    .from(notificationsTable)
    .where(
      and(
        eq(notificationsTable.anlass, notification.occasion),
        eq(notificationsTable.zustand, notification.state),
        gt(notificationsTable.gesendetAm, new Date(now.getTime() - (notification.intervalHours ?? 24) * 3_600_000)),
      ),
    )
    .orderBy(desc(notificationsTable.gesendetAm))
    .limit(1);
  if (!latest) return false;
  return latest.ok || now.getTime() - latest.sentAt.getTime() < RETRY_INTERVAL_MS;
}

export function formatNotificationMail(baseUrl: string, lines: string[], path: string): string {
  const base = baseUrl.replace(/\/$/, "");
  return [
    ...lines,
    "",
    `In Belegt ansehen: ${base}${path}`,
    "",
    "--",
    `Diese Nachricht schickt Belegt. Benachrichtigungen einstellen: ${base}/benachrichtigungen`,
  ].join("\n");
}

/** Schickt eine Mail und trägt den Versuch ein; gibt den Fehler zurück oder null */
export async function sendNotification(
  environment: NotificationEnvironment,
  entry: { occasion: string; state: string; subject: string; recipients: string[] },
  text: string,
  sentAt = new Date(),
): Promise<string | null> {
  const error = await environment
    .sendMail({ to: entry.recipients, subject: entry.subject, text })
    .then(() => null)
    .catch((err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300));
  await withActor(environment.db, ACTOR, (tx) =>
    tx.insert(notificationsTable).values({
      anlass: entry.occasion,
      zustand: entry.state,
      betreff: entry.subject,
      empfaenger: entry.recipients,
      gesendetAm: sentAt,
      ok: error === null,
      fehler: error,
    }),
  );
  return error;
}

export interface NotificationResult {
  sent: number;
  failed: number;
  deduplicated: number;
}

export async function sendNotifications(
  environment: NotificationEnvironment,
  time: NotificationTime,
): Promise<NotificationResult> {
  const settings = await loadNotificationSettings(environment.db);
  const recipients = await loadRecipients(environment.db, settings.anInhaber, settings.weitereEmpfaenger);
  const notifications = await collectNotifications(environment.db, settings.anlaesse, time);
  const result: NotificationResult = { sent: 0, failed: 0, deduplicated: 0 };
  for (const notification of notifications) {
    const to = notification.recipients ?? recipients;
    if (!to.length) continue;
    if (await alreadyNotified(environment.db, notification, time.now)) {
      result.deduplicated++;
      continue;
    }
    const error = await sendNotification(
      environment,
      { occasion: notification.occasion, state: notification.state, subject: notification.subject, recipients: to },
      formatNotificationMail(environment.baseUrl, notification.lines, notification.path),
      time.now,
    );
    if (error) result.failed++;
    else result.sent++;
  }
  return result;
}

/** Testmail an die eingestellten Empfänger (Knopf auf der Seite Benachrichtigungen) */
export async function sendTestMail(
  environment: NotificationEnvironment,
): Promise<{ recipients: string[]; error: string | null }> {
  const settings = await loadNotificationSettings(environment.db);
  const recipients = await loadRecipients(environment.db, settings.anInhaber, settings.weitereEmpfaenger);
  if (!recipients.length) return { recipients, error: "Keine Empfänger eingestellt" };
  const error = await sendNotification(
    environment,
    { occasion: "test", state: new Date().toISOString(), subject: "Belegt: Testmail", recipients },
    formatNotificationMail(
      environment.baseUrl,
      ["Diese Testmail zeigt, dass Belegt Benachrichtigungen verschicken kann."],
      "/benachrichtigungen",
    ),
  );
  return { recipients, error };
}

/** Die letzten gesendeten Benachrichtigungen für die Seite */
export async function listSentNotifications(db: Database, limit = 50) {
  return db
    .select()
    .from(notificationsTable)
    .orderBy(desc(notificationsTable.gesendetAm), desc(notificationsTable.id))
    .limit(limit);
}
