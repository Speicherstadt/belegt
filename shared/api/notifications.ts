import type { notificationsTable } from "../../server/db/schema.ts";

/* Antworten zu den Benachrichtigungen per Mail (docs/benachrichtigungen.md#benachrichtigungen), nur für den Inhaber */

/** Je Anlass: an oder aus, dazu die Schwelle (server/benachrichtigungen/einstellungen.ts prüft die Eingabe) */
export interface Occasions {
  backup: { an: boolean; tage: number };
  postfach: { an: boolean; tage: number };
  kette: { an: boolean };
  loeschung: { an: boolean };
  fristen: { an: boolean };
  eingang: { an: boolean; anzahl: number };
  workflow: { an: boolean };
}

export interface NotificationSettings {
  anlaesse: Occasions;
  anInhaber: boolean;
  weitereEmpfaenger: string[];
}

export type SentNotification = typeof notificationsTable.$inferSelect;

/** GET /api/benachrichtigungen */
export interface Notifications {
  /** MAIL_SMTP_URL ist gesetzt */
  eingerichtet: boolean;
  absender: string | null;
  einstellungen: NotificationSettings;
  gesendet: SentNotification[];
}

/** POST /api/benachrichtigungen/test */
export interface TestMail {
  empfaenger: string[];
}
