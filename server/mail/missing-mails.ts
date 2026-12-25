import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";

/**
 * Wie viele Mails je Quelle Google beim Abruf nicht herausgab und noch fehlen; Quellen ohne solche fehlen. Belegt merkt
 * sie sich (quellen_gmail_mails), versucht es bei jedem Abruf wieder und zeigt die Zahl am Postfach. Hat eine andere
 * Quelle desselben Postfachs die Mail geholt, liegt sie im Archiv und zählt nicht
 */
export async function missingMails(db: Datenbank): Promise<Map<string, number>> {
  const zeilen = await db.execute<{ id: string; zahl: number }>(sql`
    select m.quelle_id as id, count(*)::int as zahl
    from quellen_gmail_mails m join quellen q on q.id = m.quelle_id
    where not m.geholt and m.versuche > 0
      and not exists (
        select 1 from quellen_gmail_mails andere join quellen aq on aq.id = andere.quelle_id
        where andere.gmail_id = m.gmail_id and andere.geholt and aq.benutzer = q.benutzer
      )
    group by m.quelle_id`);
  return new Map([...zeilen].map((z) => [z.id, z.zahl]));
}
