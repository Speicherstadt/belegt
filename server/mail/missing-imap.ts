import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { missingImapMails } from "../db/schema-postfach.ts";

/*
 * Fehlende Mails je Ordner (quellen_imap_fehlende): Bevor letzte_uid über eine Mail hinausgeht, die nicht ankam, steht sie
 * hier, und jeder Abruf versucht sie wieder (fetch-folder.ts). Gezählt werden sie in missing-mails.ts.
 */

export interface FolderPlace {
  quelleId: string;
  ordner: string;
  uidValidity: number;
}

const inFolder = ({ quelleId, ordner }: Pick<FolderPlace, "quelleId" | "ordner">) =>
  and(
    eq(missingImapMails.quelleId, quelleId),
    eq(missingImapMails.ordnerHash, sql`md5(${ordner})`),
    eq(missingImapMails.ordner, ordner),
  );
const at = (o: FolderPlace, uid?: number) =>
  and(
    inFolder(o),
    eq(missingImapMails.uidValidity, o.uidValidity),
    uid === undefined ? undefined : eq(missingImapMails.uid, uid),
  );

/** Trägt fehlende ein. Als ein Parameter: Einzeln wären es bei Zehntausenden mehr, als Postgres je Abfrage nimmt */
export async function recordMissing(tx: Tx, { quelleId, ordner, uidValidity }: FolderPlace, uids: number[]) {
  if (!uids.length) return;
  await tx.execute(sql`
    insert into quellen_imap_fehlende (quelle_id, ordner, uid_validity, uid)
    select ${quelleId}::uuid, ${ordner}, ${uidValidity}::bigint, uid::bigint
      from jsonb_array_elements_text(${JSON.stringify(uids)}::text::jsonb) uid
    on conflict do nothing`);
}

/** Die am seltensten versuchten zuerst, damit dauerhaft abgelehnte die übrigen nie aufhalten */
export const pendingMissing = (db: Datenbank, o: FolderPlace) =>
  db
    .select({ uid: missingImapMails.uid, versuche: missingImapMails.versuche })
    .from(missingImapMails)
    .where(at(o))
    .orderBy(missingImapMails.versuche, missingImapMails.uid);

/** Angekommen, oder es gibt sie im Ordner nicht mehr */
export const forgetMissing = (db: Datenbank, o: FolderPlace, uid: number) =>
  db.delete(missingImapMails).where(at(o, uid));

export const countFailure = (db: Datenbank, o: FolderPlace, uid: number) =>
  db
    .update(missingImapMails)
    .set({ versuche: sql`${missingImapMails.versuche} + 1` })
    .where(at(o, uid));

/**
 * Der Server hat den Ordner neu nummeriert, oder es gibt ihn nicht mehr; ohne ordner: Die Quelle zeigt auf ein anderes
 * Postfach. Der Abruf beginnt von vorn, die alten UIDs sagen nichts mehr
 */
export const dropMissing = (tx: Tx, { quelleId, ordner }: { quelleId: string; ordner?: string }) =>
  tx
    .delete(missingImapMails)
    .where(ordner === undefined ? eq(missingImapMails.quelleId, quelleId) : inFolder({ quelleId, ordner }));
