import type { NotificationSettings, Notifications, Occasions, TestMail } from "../../shared/api/notifications.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import { aufruf, json } from "./api-aufruf.ts";

/* Benachrichtigungen per Mail (docs/benachrichtigungen.md#benachrichtigungen), nur für den Inhaber */

export type Anlaesse = Occasions;
export type BenachrichtigungsEinstellungen = NotificationSettings;
export type Benachrichtigungen = Serialized<Notifications>;

export const benachrichtigungenApi = {
  benachrichtigungen: () => aufruf<Benachrichtigungen>("/api/benachrichtigungen"),
  benachrichtigungenSpeichern: (e: BenachrichtigungsEinstellungen) =>
    aufruf<BenachrichtigungsEinstellungen>("/api/benachrichtigungen", { ...json(e), method: "PUT" }),
  testmail: () => aufruf<TestMail>("/api/benachrichtigungen/test", { method: "POST" }),
};
