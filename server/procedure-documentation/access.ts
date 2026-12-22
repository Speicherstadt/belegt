import { sql } from "drizzle-orm";
import type { Scope } from "../../shared/roles.ts";
import type { Datenbank } from "../db/client.ts";
import { listen as listAccessEntries } from "../zugang/einladungen.ts";
import { pflichtLaden, staende, type ZweiFaktorStand } from "../zugang/zwei-faktor.ts";

const ROLE_LABELS: Record<string, string> = {
  inhaber: "Inhaber",
  steuerberatung: "Steuerberatung",
  pruefer: "Prüfer",
  mitarbeiter: "Mitarbeiter",
};

/** Der zweite Faktor eines Zugangs in Worten */
function describeTwoFactor(s: ZweiFaktorStand | undefined): string {
  if (!s || (!s.totp && !s.passkeys)) return "ohne zweiten Faktor";
  const parts = [s.totp ? "TOTP" : "", s.passkeys ? `${s.passkeys} Passkey${s.passkeys > 1 ? "s" : ""}` : ""];
  return `zweiter Faktor: ${parts.filter(Boolean).join(" und ")}`;
}

/** Anmeldung und Pflicht zum zweiten Faktor für Abschnitt 6 */
export async function describeSignIn(db: Datenbank): Promise<string> {
  const requiredRoles = await pflichtLaden(db);
  const roleNames = requiredRoles.map((r) => ROLE_LABELS[r]).join(", ");
  return [
    "Personen melden sich mit E-Mail-Adresse und Passwort an, als zweiten Faktor mit einem Code aus einer Authenticator-App (TOTP, mit einmal nutzbaren Backup-Codes) oder mit einem Passkey.",
    requiredRoles.length
      ? `Ein zweiter Faktor ist Pflicht für: ${roleNames}; ohne ihn landet der Zugang nach der Anmeldung auf seiner Einrichtung.`
      : "Ein zweiter Faktor ist für keine Rolle Pflicht.",
    "Wer sich über den angebundenen OpenID-Connect-Anbieter anmeldet, braucht in Belegt keinen eigenen zweiten Faktor; dafür ist der Anbieter zuständig. Den zweiten Faktor eines anderen Zugangs kann der Inhaber zurücksetzen; das steht mit Akteur im Protokoll.",
  ].join(" ");
}

const formatDate = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d);

/** Der Sichtbereich eines Mitarbeiters in Worten, mit den heutigen Namen von Tags, Typen und Korrespondenten */
export function describeScope(b: Scope, names: Map<string, string>): string {
  const formatList = (ids: string[]) => ids.map((id) => `„${names.get(id) ?? "gelöscht"}“`).join(" oder ");
  const parts = [
    b.tags.length ? `Tag ${formatList(b.tags)}` : "",
    b.dokumenttypen.length ? `Dokumenttyp ${formatList(b.dokumenttypen)}` : "",
    b.korrespondenten.length ? `Korrespondent ${formatList(b.korrespondenten)}` : "",
  ].filter(Boolean);
  return [
    parts.length ? `sieht Dokumente mit ${parts.join(" und ")}` : "sieht alle Dokumente",
    b.ohneTags.length ? `außer mit Tag ${formatList(b.ohneTags)}` : "",
    b.ohneOrdnung ? "dazu Dokumente ohne Tag, Typ und Korrespondent" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Die Zugänge für Abschnitt 6 der Verfahrensdokumentation, Mitarbeiter mit Recht und Sichtbereich */
export async function describeAccess(db: Datenbank): Promise<string[]> {
  const [{ zugaenge: accessEntries }, names] = await Promise.all([
    listAccessEntries(db),
    db.execute<{ id: string; name: string }>(sql`
      select id::text, name from tags union all select id::text, name from dokumenttypen
      union all select id::text, name from korrespondenten`),
  ]);
  const name = new Map([...names].map((n) => [n.id, n.name]));
  const twoFactor = await staende(
    db,
    accessEntries.map((u) => u.id),
  );
  return accessEntries.map((u) =>
    [
      `${u.email}: ${ROLE_LABELS[u.rolle] ?? u.rolle}`,
      u.zeitraumVon && u.zeitraumBis ? `Zeitraum ${u.zeitraumVon} bis ${u.zeitraumBis}` : "",
      u.rolle === "mitarbeiter" && u.recht ? (u.recht === "bearbeiten" ? "liest und bearbeitet" : "liest") : "",
      u.rolle === "mitarbeiter" && u.sichtbereich ? describeScope(u.sichtbereich, name) : "",
      `seit ${formatDate(new Date(u.erstelltAm))}`,
      u.entzogenAm ? `entzogen am ${formatDate(new Date(u.entzogenAm))}` : "",
      describeTwoFactor(twoFactor.get(u.id)),
    ]
      .filter(Boolean)
      .join(", "),
  );
}
