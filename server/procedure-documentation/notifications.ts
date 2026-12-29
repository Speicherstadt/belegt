import type { Database } from "../db/client.ts";
import { loadNotificationSettings, type NotificationOccasion } from "../notifications/settings.ts";
import { describeVersionCheck } from "../version-check/version-check.ts";

/*
 * Benachrichtigungen per Mail für die Verfahrensdokumentation (docs/benachrichtigungen.md#benachrichtigungen): ob sie eingerichtet
 * sind und bei welchen Anlässen Belegt meldet. Sie gehören zur Überwachung des Verfahrens (Sicherung, Abruf, Kette,
 * Löschanträge, Fristen).
 */

const REASON_LABELS: Record<NotificationOccasion, string> = {
  backup: "Sicherung oder Test-Restore fehlgeschlagen oder zu alt",
  postfach: "Postfach nicht abgerufen, Aktion im Postfach fehlgeschlagen oder Firmenpostfächer geändert",
  kette: "Befund der täglichen Prüfung von Kette, Kopf und Siegeln",
  loeschung: "Löschantrag wartet auf die zweite Person",
  fristen: "Fristen der nächsten 30 Tage (wöchentlich)",
  eingang: "zu viele Dokumente im Eingang",
  workflow: "fehlgeschlagene Workflows und aufgegebene Weitergaben",
};

async function describeNotifications(db: Database, configured: boolean): Promise<string> {
  if (!configured)
    return "Benachrichtigungen per Mail sind nicht eingerichtet (kein SMTP-Server); Fehler von Sicherung, Abruf und Prüfung zeigt Belegt nur auf der Startseite und unter „Prüfung“.";
  const settings = await loadNotificationSettings(db);
  const activeReasons = (Object.keys(REASON_LABELS) as NotificationOccasion[])
    .filter((a) => settings.anlaesse[a].an)
    .map((a) => REASON_LABELS[a]);
  const recipientCount = (settings.anInhaber ? 1 : 0) + settings.weitereEmpfaenger.length;
  return activeReasons.length
    ? `Belegt meldet per Mail an ${recipientCount} Empfänger, wenn etwas Aufmerksamkeit braucht: ${activeReasons.join("; ")}. Jede gesendete Mail steht mit Anlass, Empfängern und Betreff in einem Protokoll, das nur anwächst; Mails nennen Zahlen, Namen von Postfächern und Workflows und Archivnummern, nie Inhalte von Dokumenten.`
    : "Ein SMTP-Server für Benachrichtigungen ist eingerichtet, aber alle Anlässe sind ausgeschaltet.";
}

/** Was Belegt von sich aus meldet, für Abschnitt 7: Mails und, wenn eingeschaltet, neue Versionen */
export const describeNotices = async (db: Database, mail: boolean): Promise<string[]> => [
  await describeNotifications(db, mail),
  ...(await describeVersionCheck(db)),
];
