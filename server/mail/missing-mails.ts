import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";

/**
 * Wie viele Mails je Quelle beim Abruf nicht ankamen und noch fehlen; Quellen ohne solche fehlen. Belegt merkt sie sich
 * (quellen_gmail_mails, quellen_imap_fehlende), versucht es bei jedem Abruf wieder und zeigt die Zahl am Postfach. Hat eine
 * andere Quelle desselben Postfachs die Mail geholt, liegt sie im Archiv und zählt nicht (bei JMAP zählt sie weiter, bis
 * diese Quelle sie holt). Bei IMAP nur eine später
 * angelegte: Von einer älteren weiß Belegt nicht, ob sie eine Mail schon überging, als es sich fehlende noch nicht merkte
 */
export async function missingMails(db: Datenbank): Promise<Map<string, number>> {
  const zeilen = await db.execute<{ id: string; zahl: number }>(sql`
    with staende as (
      select id as quelle_id, ordner, uid_validity, letzte_uid from quellen where art = 'imap' and not alle_ordner
      union all
      select quelle_id, ordner, uid_validity, letzte_uid from quellen_ordner where not ausgenommen
    ), fehlend as (
      select m.quelle_id
      from quellen_gmail_mails m join quellen q on q.id = m.quelle_id
      where not m.geholt and m.versuche > 0
        and not exists (
          select 1 from quellen_gmail_mails andere join quellen aq on aq.id = andere.quelle_id
          where andere.gmail_id = m.gmail_id and andere.geholt and aq.art = q.art and aq.benutzer = q.benutzer
        )
      union all
      select m.quelle_id
      from quellen_imap_fehlende m join quellen q on q.id = m.quelle_id
      where m.versuche > 0
        and not exists (
          select 1 from quellen_ordner o
          where o.quelle_id = m.quelle_id and o.ordner = m.ordner and o.ausgenommen
        )
        and not exists (
          select 1 from staende s join quellen aq on aq.id = s.quelle_id
          where s.ordner = m.ordner and s.uid_validity = m.uid_validity and s.letzte_uid >= m.uid
            and aq.id <> q.id and aq.erstellt_am > q.erstellt_am
            and aq.host = q.host and aq.port = q.port and aq.benutzer = q.benutzer
            and not exists (
              select 1 from quellen_imap_fehlende f
              where f.quelle_id = aq.id and f.ordner = m.ordner and f.uid_validity = m.uid_validity and f.uid = m.uid
            )
        )
    )
    select quelle_id as id, count(*)::int as zahl from fehlend group by quelle_id`);
  return new Map([...zeilen].map((z) => [z.id, z.zahl]));
}
