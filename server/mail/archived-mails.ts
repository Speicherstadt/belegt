import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ArchivedMail } from "../../shared/api/documents.ts";
import { type DocumentVisibility, visibleDocumentCondition } from "../access/document-visibility.ts";
import type { Database } from "../db/client.ts";
import { runWithoutJit } from "../db/run-without-jit.ts";

/** Höchstens so viele wie bei der Sammelbearbeitung */
export const ArchivedMailsInput = z.object({ messageIds: z.array(z.string()).min(1).max(500) });

/**
 * Wie die Message-ID im Archiv steht: immer mit spitzen Klammern (messageIds in server/mail/eml.ts). JMAP liefert sie
 * ohne (RFC 8621, 4.1.2.5); fehlen beide, kommen sie dazu. Sonst gleicht nichts an
 */
const stored = (id: string) => (id.startsWith("<") || id.endsWith(">") ? id : `<${id}>`);

/**
 * Je Message-ID, so wie gefragt wurde, die zuerst archivierte, nicht gelöschte Mail, die der Zugang sieht. Was fehlt,
 * steht nicht dabei, ohne Grund: Ob es eine Mail außerhalb der Sicht oder eine gelöschte gibt, darf die Antwort nicht
 * verraten.
 */
export async function findArchivedMails(
  db: Database,
  messageIds: string[],
  visibility?: DocumentVisibility,
): Promise<ArchivedMail[]> {
  // Ein Nullzeichen nimmt Postgres nicht an; im Archiv steht es in keiner Message-ID (server/mail/eml.ts)
  const asked = [...new Set(messageIds)].filter((id) => !id.includes("\0"));
  const rows = await runWithoutJit<ArchivedMail & Record<string, unknown>>(
    db,
    // Je Message-ID der Reihe nach bis zur ersten sichtbaren Mail: Eine Rundmail liegt einmal je Postfach im Archiv, und
    // die Sicht ist das Teure. Mit offset 0 sortiert Postgres die Kopien, bevor es die Sicht prüft
    sql`select a.id as "messageId", f.id as "dokumentId"
          from unnest(${sql.param([...new Set(asked.map(stored))])}::text[]) a (id)
         cross join lateral (
           select c.id from (
             select d.id, d.eingegangen_am from mails m join dokumente d on d.id = m.dokument_id
              where m.message_id = a.id
                and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
              order by d.eingegangen_am, d.id offset 0) c
            where ${visibleDocumentCondition("c.id", visibility, "few")}
            order by c.eingegangen_am, c.id limit 1) f`,
  );
  const documents = new Map(rows.map((r) => [r.messageId, r.dokumentId]));
  return asked.flatMap((messageId) => {
    const dokumentId = documents.get(stored(messageId));
    return dokumentId ? [{ messageId, dokumentId }] : [];
  });
}
