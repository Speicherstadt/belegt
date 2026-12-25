import { eq } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { quellen } from "../db/schema.ts";
import { NO_COMPANY_ACCESS } from "./company-access-error.ts";

/** Jemand hat das Postfach deaktiviert: kein Fehler am Postfach, der Abruf hört nur auf */
export class MailboxInactiveError extends Error {}

/** Wirft, wenn das Postfach deaktiviert ist; der Abruf fragt vor jeder Mail, damit „Deaktivieren“ sofort wirkt */
export async function assertActive(db: Datenbank, quelleId: string): Promise<void> {
  const [q] = await db
    .select({ aktiv: quellen.aktiv, ciphertext: quellen.ciphertext, firmenpostfachId: quellen.firmenpostfachId })
    .from(quellen)
    .where(eq(quellen.id, quelleId));
  if (!q || q.aktiv) return;
  throw new MailboxInactiveError(
    q.ciphertext || q.firmenpostfachId ? "Dieses Postfach ist deaktiviert. Aktiviere es zuerst." : NO_COMPANY_ACCESS,
  );
}
