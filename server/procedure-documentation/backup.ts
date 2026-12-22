import type { BackupState } from "../../shared/api/health.ts";

const formatTime = (iso: string) =>
  new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" }).format(
    new Date(iso),
  );

/**
 * Datensicherung für die Verfahrensdokumentation (Abschnitt 7) aus backup_status: Ziel, Rhythmus, letzter Lauf und
 * letzter Test-Restore, wie der Backup-Container sie eingetragen hat. Ohne Eintrag nichts; dann beschreibt der Betrieb
 * die Sicherung in den Angaben.
 */
export function describeBackup(state: BackupState): string[] {
  const latestBackup = state.letztesBackup;
  if (state.zustand === "keins") return [];
  const paragraphs: string[] = [];
  if (latestBackup)
    paragraphs.push(
      `Der Backup-Container sichert die Datenbank (pg_dump) und die Originale, verschlüsselt mit restic${latestBackup.ziel ? ` nach ${latestBackup.ziel}` : ""}${latestBackup.zeitplan ? `, ${latestBackup.zeitplan}` : ""}. Aufbewahrt werden 14 tägliche, 24 monatliche und 11 jährliche Stände. Die letzte Sicherung lief am ${formatTime(latestBackup.am)}${latestBackup.snapshot ? ` (Stand ${latestBackup.snapshot})` : ""}.`,
    );
  paragraphs.push(
    state.letzterTest
      ? `Beim Test-Restore spielt der Container eine Sicherung in eine Wegwerf-Datenbank ein und prüft sie mit der Prüfung von Belegt: Hash-Kette, Kopf, Siegel und jedes Original gegen seinen Hash. Zuletzt bestanden am ${formatTime(state.letzterTest.am)}: ${state.letzterTest.meldung}`
      : "Ein Test-Restore ist noch nicht gelaufen.",
  );
  for (const f of state.fehlgeschlagen)
    paragraphs.push(
      `${f.art === "backup" ? "Die letzte Sicherung" : "Der letzte Test-Restore"} am ${formatTime(f.lauf.am)} schlug fehl: ${f.lauf.meldung || "ohne Meldung"}`,
    );
  if (state.ueberfaellig) paragraphs.push("Seit mehr als zwei Tagen lief keine Sicherung erfolgreich durch.");
  return paragraphs;
}
