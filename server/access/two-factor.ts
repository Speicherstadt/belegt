import { count, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { TwoFactorState } from "../../shared/api/access.ts";
import { ROLES, type Role } from "../../shared/roles.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { anmeldungEinstellungen, passkey, session, twoFactor, user } from "../db/schema.ts";

/*
 * Zweiter Faktor (docs/zugaenge.md#zwei-faktor): TOTP mit Backup-Codes und Passkeys kommen aus den Plugins twoFactor und
 * passkey von Better Auth (server/auth.ts). Hier steht, was Belegt dazu tut: wie eine Sitzung entstand, für welche
 * Rollen ein zweiter Faktor Pflicht ist, und das Zurücksetzen durch den Inhaber oder im Notfall (emergency-two-factor.ts).
 */

export const SIGN_IN_METHODS = ["passwort", "zwei_faktor", "passkey", "oidc"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/**
 * Anmeldeweg einer neuen Sitzung aus dem Pfad des Aufrufs, der sie anlegt. Der zweite Schritt nach dem Passwort
 * (verify-totp, verify-backup-code) und das Bestätigen beim Einrichten ergeben zwei_faktor, der Passkey passkey, die
 * Rückkehr vom OIDC-Anbieter oidc (/callback/:id, docs/einbetten.md); alles andere, auch Einrichten und Einladung, zählt
 * als Passwort allein.
 */
export function signInMethodFromPath(path: string | undefined): SignInMethod {
  if (path?.startsWith("/two-factor/verify-")) return "zwei_faktor";
  if (path === "/passkey/verify-authentication") return "passkey";
  if (path === "/callback/:id" || path?.startsWith("/oauth2/callback")) return "oidc";
  return "passwort";
}

/** Eine Sitzung mit zweitem Faktor oder über den OIDC-Anbieter, der dann für die Anmeldung zuständig ist */
export const hasSecondFactor = (method: unknown) =>
  method === "zwei_faktor" || method === "passkey" || method === "oidc";

export const TwoFactorPolicyInput = z.object({ rollen: z.array(z.enum(ROLES)).max(ROLES.length) });

/** Rollen, für die ein zweiter Faktor Pflicht ist */
export async function loadTwoFactorPolicy(db: Datenbank): Promise<Role[]> {
  const [e] = await db
    .select({ rollen: anmeldungEinstellungen.zweiFaktorPflicht })
    .from(anmeldungEinstellungen)
    .where(eq(anmeldungEinstellungen.id, 1));
  return (e?.rollen ?? []).filter((r): r is Role => (ROLES as readonly string[]).includes(r));
}

export async function setTwoFactorPolicy(db: Datenbank, roles: Role[], actor: string): Promise<Role[]> {
  const orderedRoles = ROLES.filter((r) => roles.includes(r));
  await mitAkteur(db, actor, (tx) =>
    tx
      .insert(anmeldungEinstellungen)
      .values({ id: 1, zweiFaktorPflicht: [...orderedRoles] })
      .onConflictDoUpdate({
        target: anmeldungEinstellungen.id,
        set: { zweiFaktorPflicht: [...orderedRoles], geaendertAm: sql`now()` },
      }),
  );
  return orderedRoles;
}

/** Ob ein Zugang erst einen zweiten Faktor einrichten muss, bevor er etwas anderes aufruft */
export const requiresTwoFactorSetup = (requiredRoles: Role[], role: Role, method: unknown) =>
  requiredRoles.includes(role) && !hasSecondFactor(method);

export type UserTwoFactorState = TwoFactorState;

/** TOTP und Zahl der Passkeys je Zugang, für die Liste der Zugänge und die Verfahrensdokumentation */
export async function loadTwoFactorStates(db: Datenbank, ids: string[]): Promise<Map<string, UserTwoFactorState>> {
  if (!ids.length) return new Map();
  const [totp, keys] = await Promise.all([
    db.select({ id: user.id, an: user.twoFactorEnabled }).from(user).where(inArray(user.id, ids)),
    db
      .select({ id: passkey.userId, anzahl: count() })
      .from(passkey)
      .where(inArray(passkey.userId, ids))
      .groupBy(passkey.userId),
  ]);
  const passkeyCounts = new Map(keys.map((k) => [k.id, Number(k.anzahl)]));
  return new Map(totp.map((t) => [t.id, { totp: t.an, passkeys: passkeyCounts.get(t.id) ?? 0 }]));
}

export async function loadTwoFactorState(db: Datenbank, id: string): Promise<UserTwoFactorState> {
  return (await loadTwoFactorStates(db, [id])).get(id) ?? { totp: false, passkeys: 0 };
}

/**
 * Entfernt TOTP, Backup-Codes und Passkeys eines Zugangs und beendet seine Sitzungen; im Audit-Log mit dem Akteur.
 * Danach meldet er sich mit dem Passwort an und richtet neu ein (bei Pflicht zwangsweise). false, wenn es ihn nicht gibt.
 */
export async function resetTwoFactor(db: Datenbank, id: string, actor: string): Promise<boolean> {
  return mitAkteur(db, actor, async (tx) => {
    const [z] = await tx
      .update(user)
      .set({ twoFactorEnabled: false })
      .where(eq(user.id, id))
      .returning({ id: user.id });
    if (!z) return false;
    await tx.delete(twoFactor).where(eq(twoFactor.userId, id));
    await tx.delete(passkey).where(eq(passkey.userId, id));
    await tx.delete(session).where(eq(session.userId, id));
    return true;
  });
}

/** Ob ein Zugang Passkeys, aber kein TOTP hat: Dann meldet er sich nur mit dem Passkey an, nicht mit dem Passwort */
export async function hasOnlyPasskey(db: Datenbank, id: string): Promise<boolean> {
  const s = await loadTwoFactorState(db, id);
  return !s.totp && s.passkeys > 0;
}

/** Der Zugang mit dieser Adresse (für das Notfall-Skript) */
export async function findAccessByEmail(db: Datenbank, email: string) {
  const [z] = await db
    .select({ id: user.id, email: user.email, role: user.role })
    .from(user)
    .where(eq(user.email, email.trim().toLowerCase()));
  return z ?? null;
}
