import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { NotificationSettings, Occasions } from "../../shared/api/notifications.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { benachrichtigungEinstellungen } from "../db/schema.ts";

/*
 * Einstellungen der Benachrichtigungen (docs/betrieb.md#benachrichtigungen): je Anlass an oder aus, dazu die Schwelle.
 * Fehlt ein Anlass in der gespeicherten Zeile (älterer Stand), gilt seine Vorgabe.
 */

const enabled = (defaultValue: boolean) => z.boolean().default(defaultValue);
const dayThreshold = (defaultValue: number) => z.number().int().min(1).max(60).default(defaultValue);

export const NotificationOccasionsSchema = z.object({
  /** Backup oder Test-Restore fehlgeschlagen, oder seit `tage` Tagen kein erfolgreiches Backup */
  backup: z.object({ an: enabled(true), tage: dayThreshold(2) }).default({ an: true, tage: 2 }),
  /** Postfach seit `tage` Tagen nicht erfolgreich abgerufen, oder eine Aktion im Postfach fehlgeschlagen */
  postfach: z.object({ an: enabled(true), tage: dayThreshold(1) }).default({ an: true, tage: 1 }),
  /** Die tägliche Prüfung der Kette meldet Befunde */
  kette: z.object({ an: enabled(true) }).default({ an: true }),
  /** Ein Löschantrag wartet auf die zweite Person (an die, die bestätigen dürfen) */
  loeschung: z.object({ an: enabled(true) }).default({ an: true }),
  /** Wöchentlich: Fristen, die in den nächsten 30 Tagen enden */
  fristen: z.object({ an: enabled(true) }).default({ an: true }),
  /** Mehr als `anzahl` Dokumente im Eingang */
  eingang: z
    .object({ an: enabled(false), anzahl: z.number().int().min(1).max(100_000).default(50) })
    .default({ an: false, anzahl: 50 }),
  /** Workflows sind fehlgeschlagen */
  workflow: z.object({ an: enabled(true) }).default({ an: true }),
});
export type NotificationOccasion = keyof Occasions;
export const NOTIFICATION_OCCASIONS = Object.keys(NotificationOccasionsSchema.shape) as NotificationOccasion[];

export const NotificationSettingsInput = z.object({
  anlaesse: NotificationOccasionsSchema,
  anInhaber: z.boolean(),
  weitereEmpfaenger: z.array(z.email().max(254)).max(20),
});

export async function loadNotificationSettings(db: Datenbank): Promise<NotificationSettings> {
  const [settings] = await db
    .select()
    .from(benachrichtigungEinstellungen)
    .where(eq(benachrichtigungEinstellungen.id, 1));
  const occasions = NotificationOccasionsSchema.safeParse(settings?.anlaesse ?? {});
  return {
    anlaesse: occasions.success ? occasions.data : NotificationOccasionsSchema.parse({}),
    anInhaber: settings?.anInhaber ?? true,
    weitereEmpfaenger: settings?.weitereEmpfaenger ?? [],
  };
}

export async function saveNotificationSettings(
  db: Datenbank,
  input: NotificationSettings,
  actor: string,
): Promise<NotificationSettings> {
  const values = {
    ...input,
    weitereEmpfaenger: [...new Set(input.weitereEmpfaenger.map((address) => address.toLowerCase()))],
  };
  await mitAkteur(db, actor, (tx) =>
    tx
      .insert(benachrichtigungEinstellungen)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: benachrichtigungEinstellungen.id, set: { ...values, geaendertAm: sql`now()` } }),
  );
  return loadNotificationSettings(db);
}
