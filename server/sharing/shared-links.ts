import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { SharedLink } from "../../shared/api/documents.ts";
import { mitAkteur as withActor } from "../db/akteur.ts";
import type { Datenbank as Database } from "../db/client.ts";
import {
  freigabeAbrufe as linkDownloads,
  freigaben as linkGrants,
  freigabeWiderrufe as linkRevocations,
} from "../db/schema.ts";
import { createLinkGrant, isLinkToken, tokenHash } from "./open-with.ts";

/*
 * Teilen per Link: Der Inhaber gibt jemandem ohne Zugang das Original eines Dokuments, für 1, 7 oder 30 Tage. Der Link
 * ist eine Freigabe mit Zweck „teilen“ (freigaben, nur ihr Hash gespeichert); Widerruf und jeder Abruf stehen in eigenen
 * Tabellen, die nur anwachsen, mit Audit-Log. Postgres lässt einen widerrufenen oder abgelaufenen Link nicht abrufen.
 */

export const SHARE_DURATIONS_DAYS = [1, 7, 30] as const;
export type ShareDurationDays = (typeof SHARE_DURATIONS_DAYS)[number];

/** Legt einen Link an; den Klartext gibt es nur hier */
export function createSharedLink(db: Database, documentId: string, actor: string, days: ShareDurationDays) {
  return createLinkGrant(db, documentId, actor, days * 24 * 60, "teilen");
}

// Spalten der äußeren Tabelle in Unterabfragen ausgeschrieben: Drizzle ließe den Tabellennamen weg, und "id" träfe
// dann die innere Tabelle
const activeSharedLinkCondition = () =>
  and(
    eq(linkGrants.zweck, "teilen"),
    gt(linkGrants.gueltigBis, sql`now()`),
    sql`not exists (select 1 from ${linkRevocations} w where w.freigabe_id = "freigaben"."id")`,
  );
/** Gilt und das Dokument ist nicht gelöscht: für Liste und Zahlen (der Abruf antwortet bei Löschung mit 410) */
const activeArchivedLinkCondition = () =>
  and(
    activeSharedLinkCondition(),
    sql`not exists (select 1 from loeschungen l
                     where l.dokument_id = "freigaben"."dokument_id" and l.bestaetigt_am is not null)`,
  );

/** Link und Dokument eines gültigen, nicht widerrufenen geteilten Links oder null */
export async function redeemSharedLink(
  db: Database,
  token: string,
): Promise<{ freigabeId: string; dokumentId: string } | null> {
  if (!isLinkToken(token)) return null;
  const [grant] = await db
    .select({ freigabeId: linkGrants.id, dokumentId: linkGrants.dokumentId })
    .from(linkGrants)
    .where(and(eq(linkGrants.tokenHash, tokenHash(token)), activeSharedLinkCondition()));
  return grant ?? null;
}

/** Hält einen Abruf fest; false, wenn der Link inzwischen widerrufen oder abgelaufen ist (Postgres lehnt dann ab) */
export async function recordLinkDownload(db: Database, grantId: string): Promise<boolean> {
  try {
    await withActor(db, `link:${grantId}`, (tx) => tx.insert(linkDownloads).values({ freigabeId: grantId }));
    return true;
  } catch {
    return false;
  }
}

/** Die gültigen Links eines Dokuments, neueste zuerst, mit Zahl und Zeit der Abrufe */
export async function listSharedLinks(db: Database, documentId: string): Promise<SharedLink[]> {
  const rows = await db
    .select({
      id: linkGrants.id,
      erstelltVon: linkGrants.erstelltVon,
      erstelltAm: linkGrants.erstelltAm,
      gueltigBis: linkGrants.gueltigBis,
      abrufe: sql<number>`(select count(*)::int from ${linkDownloads} a where a.freigabe_id = "freigaben"."id")`,
      letzterAbruf: sql<
        string | null
      >`(select max(a.abgerufen_am) from ${linkDownloads} a where a.freigabe_id = "freigaben"."id")`,
    })
    .from(linkGrants)
    .where(and(eq(linkGrants.dokumentId, documentId), activeArchivedLinkCondition()))
    .orderBy(desc(linkGrants.erstelltAm));
  return rows.map((row) => ({ ...row, letzterAbruf: row.letzterAbruf ? new Date(row.letzterAbruf) : null }));
}

/** Widerruft einen gültigen geteilten Link des Dokuments; false, wenn es keinen solchen gibt */
export async function revokeSharedLink(
  db: Database,
  documentId: string,
  grantId: string,
  actor: string,
): Promise<boolean> {
  // Zwei gleichzeitige Widerrufe: Der zweite scheitert am Primärschlüssel und gilt als „schon widerrufen“
  return withActor(db, actor, async (tx) => {
    const [grant] = await tx
      .select({ id: linkGrants.id })
      .from(linkGrants)
      .leftJoin(linkRevocations, eq(linkRevocations.freigabeId, linkGrants.id))
      .where(
        and(
          eq(linkGrants.id, grantId),
          eq(linkGrants.dokumentId, documentId),
          eq(linkGrants.zweck, "teilen"),
          gt(linkGrants.gueltigBis, sql`now()`),
          isNull(linkRevocations.freigabeId),
        ),
      );
    if (!grant) return false;
    await tx.insert(linkRevocations).values({ freigabeId: grantId, widerrufenVon: actor });
    return true;
  }).catch(() => false);
}

/** Wie viele geteilte Links es gibt und wie viele gerade gelten (für die Verfahrensdokumentation) */
export async function countSharedLinks(db: Database): Promise<{ jemals: number; aktiv: number }> {
  const [totals] = await db
    .select({
      jemals: sql<number>`count(*)::int`,
      aktiv: sql<number>`(count(*) filter (where ${activeArchivedLinkCondition()}))::int`,
    })
    .from(linkGrants)
    .where(eq(linkGrants.zweck, "teilen"));
  return { jemals: totals?.jemals ?? 0, aktiv: totals?.aktiv ?? 0 };
}
