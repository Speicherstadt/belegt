import type { NotificationSettings, Notifications, TestMail } from "../../shared/api/notifications.ts";
import type { AuthenticatedUser } from "../auth.ts";
import { listSentNotifications, sendTestMail } from "../notifications/notify.ts";
import {
  loadNotificationSettings,
  NotificationSettingsInput,
  saveNotificationSettings,
} from "../notifications/settings.ts";
import { type App, type AppEnvironment, akteur } from "./common.ts";

/*
 * Benachrichtigungen per Mail (docs/benachrichtigungen.md#benachrichtigungen): Einstellungen, letzte gesendete und Testmail, nur
 * für den Inhaber mit Sitzung. Verschickt wird im Worker; die Adresse des SMTP-Servers und das Passwort nennt keine
 * Antwort, nur ob der Versand eingerichtet ist und mit welchem Absender.
 */
const isSessionOwner = (user: AuthenticatedUser) => user.role === "inhaber" && !user.token;

export function notificationRoutes(app: App, environment: AppEnvironment) {
  const { db } = environment;
  const baseUrl = String(environment.auth.options.baseURL);

  app.get("/api/benachrichtigungen", async (c) => {
    if (!isSessionOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const [settings, sent] = await Promise.all([loadNotificationSettings(db), listSentNotifications(db)]);
    return c.json({
      eingerichtet: !!environment.mail,
      absender: environment.mail?.sender ?? null,
      einstellungen: settings,
      gesendet: sent,
    } satisfies Notifications);
  });

  app.put("/api/benachrichtigungen", async (c) => {
    const user = c.get("nutzer");
    if (!isSessionOwner(user)) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const input = NotificationSettingsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "Ungültige Einstellungen", details: input.error.issues }, 400);
    return c.json((await saveNotificationSettings(db, input.data, akteur(user))) satisfies NotificationSettings);
  });

  app.post("/api/benachrichtigungen/test", async (c) => {
    if (!isSessionOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    if (!environment.mail) return c.json({ fehler: "Kein Versand eingerichtet (MAIL_SMTP_URL)" }, 503);
    const result = await sendTestMail({ db, sendMail: environment.mail.sendMail, baseUrl });
    return result.error
      ? c.json({ fehler: result.error, empfaenger: result.recipients }, 502)
      : c.json({ empfaenger: result.recipients } satisfies TestMail);
  });
}
