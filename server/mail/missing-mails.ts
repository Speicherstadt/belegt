import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";

/**
 * Wie viele Mails je Quelle beim Abruf nicht ankamen und noch fehlen; Quellen ohne solche fehlen. Belegt merkt sie sich
 * (quellen_gmail_mails, fehlende_uids), versucht es bei jedem Abruf wieder und zeigt die Zahl am Postfach
 */
export async function missingMails(db: Datenbank): Promise<Map<string, number>> {
  const zeilen = await db.execute<{ id: string; zahl: number }>(sql`
    select quelle_id as id, sum(zahl)::int as zahl from (
      select quelle_id, count(*) as zahl from quellen_gmail_mails where not geholt and versuche > 0 group by quelle_id
      union all
      select id, cardinality(fehlende_uids) from quellen where not alle_ordner
      union all
      select quelle_id, cardinality(fehlende_uids) from quellen_ordner where not ausgenommen
    ) x group by quelle_id having sum(zahl) > 0`);
  return new Map([...zeilen].map((z) => [z.id, z.zahl]));
}
