import { createHash, randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { account, passwordLinksTable, session, user } from "../db/schema.ts";

/*
 * Passwort vergessen (docs/anmeldung.md#passwort-vergessen): Der Inhaber (oder im Notfall emergency-password.ts) stellt
 * einen Link aus, mit dem die Person ihr neues Passwort selbst setzt. Der zweite Faktor bleibt, wie er ist.
 */

/** Wie lange ein Link gilt */
export const PASSWORD_LINK_VALID_HOURS = 24;
/** Wie bei Better Auth (emailAndPassword in server/auth.ts) */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

/** Gespeichert wird nur der SHA-256; wer die Datenbank liest, kann keinen Link einlösen */
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Stellt einen Link für den Zugang aus und macht seine anderen offenen Links ungültig. Der Pfad (mit Token) steht nur im
 * Rückgabewert. null, wenn es den Zugang nicht gibt, er entzogen ist oder kein Passwort hat (nur OIDC).
 */
export async function issuePasswordLink(db: Database, id: string, actor: string): Promise<string | null> {
  const token = randomBytes(32).toString("base64url");
  const ok = await withActor(db, actor, async (tx) => {
    const [z] = await tx
      .select({ id: user.id })
      .from(user)
      .innerJoin(account, and(eq(account.userId, user.id), eq(account.providerId, "credential")))
      .where(and(eq(user.id, id), isNull(user.entzogenAm), isNotNull(account.password)));
    if (!z) return false;
    await tx
      .delete(passwordLinksTable)
      .where(and(eq(passwordLinksTable.userId, id), isNull(passwordLinksTable.eingeloestAm)));
    await tx.insert(passwordLinksTable).values({
      tokenHash: hash(token),
      userId: id,
      gueltigBis: new Date(Date.now() + PASSWORD_LINK_VALID_HOURS * 3600_000),
    });
    return true;
  });
  return ok ? `/passwort/${token}` : null;
}

/**
 * Setzt das Passwort mit dem Link: löst ihn in derselben Anweisung ein, die ihn prüft (zwei gleichzeitige Aufrufe
 * bekommen ihn nicht beide), schreibt den Hash von Better Auth und beendet alle Sitzungen. false bei ungültigem Link; der teure Hash entsteht erst nach dem Einlösen, ein erratener Link kostet nichts.
 */
export async function setPasswordFromLink(db: Database, token: string, password: string): Promise<boolean> {
  return withActor(db, "system:passwort-link", async (tx) => {
    const [l] = await tx
      .update(passwordLinksTable)
      .set({ eingeloestAm: sql`now()` })
      .where(
        and(
          eq(passwordLinksTable.tokenHash, hash(token)),
          isNull(passwordLinksTable.eingeloestAm),
          gt(passwordLinksTable.gueltigBis, sql`now()`),
          // Ein entzogener Zugang setzt kein Passwort mehr
          sql`not exists (select 1 from "user" u where u.id = ${passwordLinksTable.userId} and u.entzogen_am is not null)`,
        ),
      )
      .returning({ userId: passwordLinksTable.userId });
    if (!l) return false;
    const [z] = await tx
      .update(account)
      .set({ password: await hashPassword(password), updatedAt: sql`now()` })
      .where(and(eq(account.userId, l.userId), eq(account.providerId, "credential")))
      .returning({ id: account.id });
    // Kein Konto mit Passwort mehr: wie ein ungültiger Link
    if (!z) return false;
    await tx.delete(session).where(eq(session.userId, l.userId));
    return true;
  });
}
