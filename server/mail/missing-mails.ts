import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";

/**
 * Wie viele Mails je Quelle Google beim Abruf nicht herausgab und noch fehlen; Quellen ohne solche fehlen. Belegt merkt
 * sie sich (quellen_gmail_mails), versucht es bei jedem Abruf wieder und zeigt die Zahl am Postfach
 */
export async function missingMails(db: Datenbank): Promise<Map<string, number>> {
  const zeilen = await db.execute<{ id: string; zahl: number }>(sql`
    select m.quelle_id as id, count(*)::int as zahl
    from quellen_gmail_mails m
    where not m.geholt and m.versuche > 0
    group by m.quelle_id`);
  return new Map([...zeilen].map((z) => [z.id, z.zahl]));
}
