import { and, eq, inArray } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { gmailMessages, type quellen } from "../db/schema.ts";
import { fetchGmail, type GmailOptions } from "./gmail.ts";

export const GMAIL_READ_ONLY =
  "Bei Google Workspace darf Belegt nur lesen: Eine Aktion bräuchte Schreibrechte auf jedes Postfach der Firma. Die Mails bleiben dort, wie sie sind.";

/** Welche der Kennungen diese Quelle schon geholt hat */
async function knownIds(db: Datenbank, quelleId: string, ids: string[]): Promise<ReadonlySet<string>> {
  const zeilen = await db
    .select({ id: gmailMessages.gmailId })
    .from(gmailMessages)
    .where(and(eq(gmailMessages.quelleId, quelleId), inArray(gmailMessages.gmailId, ids)));
  return new Set(zeilen.map((z) => z.id));
}

/**
 * Holt neue Mails einer Quelle aus Google Workspace und merkt sich jede geholte Kennung (quellen_gmail_mails). Ein
 * abgebrochener Abruf macht so weiter, wo er war. Gibt den neuen Stand zurück; er gilt erst, wenn alles geholt ist.
 */
export const fetchGmailSource = (
  db: Datenbank,
  q: Pick<typeof quellen.$inferSelect, "id" | "benutzer" | "ordner" | "alleOrdner" | "jmapStand">,
  geheimnis: string,
  aufnehmen: (roh: Uint8Array, id: string) => Promise<void>,
  optionen: GmailOptions,
): Promise<string> =>
  fetchGmail(
    { geheimnis, adresse: q.benutzer, label: q.alleOrdner ? null : q.ordner, stand: q.jmapStand },
    {
      bekannte: (ids) => knownIds(db, q.id, ids),
      aufnehmen: async (roh, id) => {
        await aufnehmen(roh, id);
        await db.insert(gmailMessages).values({ quelleId: q.id, gmailId: id }).onConflictDoNothing();
      },
    },
    optionen,
  );
