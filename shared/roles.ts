/**
 * Rollen eines Zugangs: Inhaber darf alles, Steuerberatung und Prüfer nur lesen; Mitarbeiter sehen nur ihren
 * Sichtbereich und bearbeiten darin, wenn ihr Recht es erlaubt (docs/zugaenge.md)
 */
export const ROLES = ["inhaber", "steuerberatung", "pruefer", "mitarbeiter"] as const;
export type Role = (typeof ROLES)[number];

/** Recht eines Mitarbeiters innerhalb seines Sichtbereichs */
export const PERMISSIONS = ["lesen", "bearbeiten"] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * Welche Dokumente ein Mitarbeiter sieht: IDs von Tags, Dokumenttypen und Korrespondenten. Innerhalb einer Art reicht
 * einer (ODER), zwischen den Arten müssen alle passen (UND); eine leere Liste schränkt nicht ein. Ein Tag aus
 * ohneTags schließt ein Dokument immer aus. ohneOrdnung: auch Dokumente ganz ohne Tag, Typ und Korrespondent.
 * mailadressen: dazu Mails, in denen eine davon als Absender, „An“ oder „Cc“ steht, samt Anhängen. nurEigeneMails: nur
 * diese; die übrigen Angaben außer ohneTags zählen dann nicht.
 */
export interface Scope {
  tags: string[];
  dokumenttypen: string[];
  korrespondenten: string[];
  ohneTags: string[];
  ohneOrdnung: boolean;
  /** Klein geschrieben; fehlt wie nurEigeneMails in Sichtbereichen, die vor dieser Angabe gespeichert sind */
  mailadressen?: string[];
  nurEigeneMails?: boolean;
}

/** Höchstens so viele Mailadressen in einem Sichtbereich */
export const MAX_SCOPE_ADDRESSES = 50;

/** Eine Mailadresse, wie Belegt sie vergleicht: ganz, ohne Groß- und Kleinschreibung; null, wenn es keine ist */
export function scopeAddress(input: string): string | null {
  const address = input.trim().toLowerCase();
  return address.length <= 320 && /^[^\s@,;<>"]+@[^\s@,;<>"]+$/.test(address) ? address : null;
}

export const canWrite = (role: Role | null | undefined): boolean => role === "inhaber";

/**
 * Wer Empfänger aus dem SMTP-Umschlag sehen und danach suchen darf, auch BCC: Inhaber, Steuerberatung und Prüfer mit
 * einer Sitzung. Mitarbeiter nicht, und kein API-Token: Wer die Ausgabe des Programms liest, weiß Belegt nicht. Nach
 * derselben Regel gibt Belegt einen Journalbericht als Original heraus (server/http/original.ts)
 */
export const canSeeEnvelopes = (user: { role: Role; token?: unknown } | null | undefined): boolean =>
  !!user && !user.token && ["inhaber", "steuerberatung", "pruefer"].includes(user.role);

/** Wer Dokumente aufnehmen, einordnen und ordnen darf: der Inhaber und Mitarbeiter mit dem Recht bearbeiten */
export const canEdit = (n: { role: Role; recht?: Permission | null } | null | undefined): boolean =>
  !!n && (n.role === "inhaber" || (n.role === "mitarbeiter" && n.recht === "bearbeiten"));
