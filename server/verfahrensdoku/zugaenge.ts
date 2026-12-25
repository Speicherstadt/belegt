import { sql } from "drizzle-orm";
import { countLabel } from "../../shared/count.ts";
import type { Scope } from "../../shared/roles.ts";
import { listAccess } from "../access/invitations.ts";
import { loadTwoFactorPolicy, loadTwoFactorStates, type UserTwoFactorState } from "../access/two-factor.ts";
import { loadAccessLogSettings } from "../access-log/access-log.ts";
import type { Datenbank } from "../db/client.ts";

const ROLLE: Record<string, string> = {
  inhaber: "Inhaber",
  steuerberatung: "Steuerberatung",
  pruefer: "Prüfer",
  mitarbeiter: "Mitarbeiter",
};

/** Der zweite Faktor eines Zugangs in Worten */
function zweiFaktorText(s: UserTwoFactorState | undefined): string {
  if (!s || (!s.totp && !s.passkeys)) return "ohne zweiten Faktor";
  const teile = [s.totp ? "TOTP" : "", s.passkeys ? `${s.passkeys} Passkey${s.passkeys > 1 ? "s" : ""}` : ""];
  return `zweiter Faktor: ${teile.filter(Boolean).join(" und ")}`;
}

/** Anmeldung und Pflicht zum zweiten Faktor */
async function anmeldungBeschreiben(db: Datenbank): Promise<string> {
  const pflicht = await loadTwoFactorPolicy(db);
  const fuer = pflicht.map((r) => ROLLE[r]).join(", ");
  return [
    "Personen melden sich mit E-Mail-Adresse und Passwort an, als zweiten Faktor mit einem Code aus einer Authenticator-App (TOTP, mit einmal nutzbaren Backup-Codes) oder mit einem Passkey.",
    pflicht.length
      ? `Ein zweiter Faktor ist Pflicht für: ${fuer}; ohne ihn landet der Zugang nach der Anmeldung auf seiner Einrichtung.`
      : "Ein zweiter Faktor ist für keine Rolle Pflicht.",
    "Wer sich über den angebundenen OpenID-Connect-Anbieter anmeldet, braucht in Belegt keinen eigenen zweiten Faktor; dafür ist der Anbieter zuständig. Den zweiten Faktor eines anderen Zugangs kann der Inhaber zurücksetzen; das steht mit Akteur im Protokoll.",
  ].join(" ");
}

const tag = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d);

/** Ob Zugriffe protokolliert werden und wie lange die Einträge bleiben */
async function describeAccessLog(db: Datenbank): Promise<string> {
  const { an, tage } = await loadAccessLogSettings(db);
  const deleted = `löscht Belegt nach ${countLabel(tage, "Tag", "Tagen")}`;
  const backup =
    "Die Sicherung durch den Backup-Container enthält diese Einträge nicht, andere Kopien der Datenbank können sie länger enthalten.";
  return an
    ? `Im Zugriffsprotokoll hält Belegt fest, wer ein Dokument öffnet, herunterlädt oder in ein Postfach zurücklegt; die Einträge ${deleted}. Es steht wegen der personenbezogenen Daten neben dem Protokoll der Änderungen und nicht in dessen Hash-Kette. Nur der Inhaber sieht es; Ein- und Ausschalten und die Frist stehen mit Akteur im Protokoll der Änderungen. ${backup}`
    : `Wer ein Dokument nur öffnet oder herunterlädt, hält Belegt nicht fest; das Zugriffsprotokoll ist ausgeschaltet. Einträge aus einer früheren Zeit ${deleted}. ${backup}`;
}

/** Anmeldung, zweiter Faktor und Zugriffsprotokoll für Abschnitt 6 */
export const zugriffBeschreiben = (db: Datenbank): Promise<string[]> =>
  Promise.all([anmeldungBeschreiben(db), describeAccessLog(db)]);

/** Der Sichtbereich eines Mitarbeiters in Worten, mit den heutigen Namen von Tags, Typen und Korrespondenten */
export function sichtbereichText(b: Scope, namen: Map<string, string>): string {
  const liste = (ids: string[]) => ids.map((id) => `„${namen.get(id) ?? "gelöscht"}“`).join(" oder ");
  const teile = [
    b.tags.length ? `Tag ${liste(b.tags)}` : "",
    b.dokumenttypen.length ? `Dokumenttyp ${liste(b.dokumenttypen)}` : "",
    b.korrespondenten.length ? `Korrespondent ${liste(b.korrespondenten)}` : "",
  ].filter(Boolean);
  const mails = b.mailadressen?.length
    ? `Mails von oder an ${b.mailadressen.map((a) => `„${a}“`).join(" oder ")} mit ihren Anhängen`
    : "";
  if (b.nurEigeneMails)
    return [`sieht nur ${mails}`, b.ohneTags.length ? `außer mit Tag ${liste(b.ohneTags)}` : ""]
      .filter(Boolean)
      .join(", ");
  return [
    teile.length ? `sieht Dokumente mit ${teile.join(" und ")}` : "sieht alle Dokumente",
    mails && `dazu ${mails}`,
    b.ohneTags.length ? `außer mit Tag ${liste(b.ohneTags)}` : "",
    b.ohneOrdnung ? "dazu Dokumente ohne Tag, Typ und Korrespondent" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Die Zugänge für Abschnitt 6 der Verfahrensdokumentation, Mitarbeiter mit Recht und Sichtbereich */
export async function zugaengeBeschreiben(db: Datenbank): Promise<string[]> {
  const [{ zugaenge }, namen] = await Promise.all([
    listAccess(db),
    db.execute<{ id: string; name: string }>(sql`
      select id::text, name from tags union all select id::text, name from dokumenttypen
      union all select id::text, name from korrespondenten`),
  ]);
  const name = new Map([...namen].map((n) => [n.id, n.name]));
  const zweiFaktor = await loadTwoFactorStates(
    db,
    zugaenge.map((u) => u.id),
  );
  return zugaenge.map((u) =>
    [
      `${u.email}: ${ROLLE[u.rolle] ?? u.rolle}`,
      u.zeitraumVon && u.zeitraumBis ? `Zeitraum ${u.zeitraumVon} bis ${u.zeitraumBis}` : "",
      u.rolle === "mitarbeiter" && u.recht ? (u.recht === "bearbeiten" ? "liest und bearbeitet" : "liest") : "",
      u.rolle === "mitarbeiter" && u.sichtbereich ? sichtbereichText(u.sichtbereich, name) : "",
      `seit ${tag(new Date(u.erstelltAm))}`,
      u.entzogenAm ? `entzogen am ${tag(new Date(u.entzogenAm))}` : "",
      zweiFaktorText(zweiFaktor.get(u.id)),
    ]
      .filter(Boolean)
      .join(", "),
  );
}
