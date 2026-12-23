import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { SharedLink } from "../../shared/api/documents.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { shareDownloadsTable, shareLinksTable, shareRevocationsTable } from "../db/schema.ts";
import { freigeben, tokenGueltig, tokenHash } from "./freigabe.ts";

/*
 * Teilen per Link: Der Inhaber gibt jemandem ohne Zugang das Original eines Dokuments, für 1, 7 oder 30 Tage. Der Link
 * ist eine Freigabe mit Zweck „teilen“ (freigaben, nur ihr Hash gespeichert); Widerruf und jeder Abruf stehen in eigenen
 * Tabellen, die nur anwachsen, mit Audit-Log. Postgres lässt einen widerrufenen oder abgelaufenen Link nicht abrufen.
 */

export const TAGE = [1, 7, 30] as const;
export type Tage = (typeof TAGE)[number];

export type GeteilterLink = SharedLink;

/** Legt einen Link an; den Klartext gibt es nur hier */
export function teilen(db: Database, dokumentId: string, akteur: string, tage: Tage) {
  return freigeben(db, dokumentId, akteur, tage * 24 * 60, "teilen");
}

// Spalten der äußeren Tabelle in Unterabfragen ausgeschrieben: Drizzle ließe den Tabellennamen weg, und "id" träfe
// dann die innere Tabelle
const gilt = () =>
  and(
    eq(shareLinksTable.zweck, "teilen"),
    gt(shareLinksTable.gueltigBis, sql`now()`),
    sql`not exists (select 1 from ${shareRevocationsTable} w where w.freigabe_id = "freigaben"."id")`,
  );
/** Gilt und das Dokument ist nicht gelöscht: für Liste und Zahlen (der Abruf antwortet bei Löschung mit 410) */
const giltNochImArchiv = () =>
  and(
    gilt(),
    sql`not exists (select 1 from loeschungen l
                     where l.dokument_id = "freigaben"."dokument_id" and l.bestaetigt_am is not null)`,
  );

/** Link und Dokument eines gültigen, nicht widerrufenen geteilten Links oder null */
export async function einloesenGeteilt(
  db: Database,
  token: string,
): Promise<{ freigabeId: string; dokumentId: string } | null> {
  if (!tokenGueltig(token)) return null;
  const [f] = await db
    .select({ freigabeId: shareLinksTable.id, dokumentId: shareLinksTable.dokumentId })
    .from(shareLinksTable)
    .where(and(eq(shareLinksTable.tokenHash, tokenHash(token)), gilt()));
  return f ?? null;
}

/** Hält einen Abruf fest; false, wenn der Link inzwischen widerrufen oder abgelaufen ist (Postgres lehnt dann ab) */
export async function abrufFesthalten(db: Database, freigabeId: string): Promise<boolean> {
  try {
    await withActor(db, `link:${freigabeId}`, (tx) => tx.insert(shareDownloadsTable).values({ freigabeId }));
    return true;
  } catch {
    return false;
  }
}

/** Die gültigen Links eines Dokuments, neueste zuerst, mit Zahl und Zeit der Abrufe */
export async function geteilteListen(db: Database, dokumentId: string): Promise<GeteilterLink[]> {
  const zeilen = await db
    .select({
      id: shareLinksTable.id,
      erstelltVon: shareLinksTable.erstelltVon,
      erstelltAm: shareLinksTable.erstelltAm,
      gueltigBis: shareLinksTable.gueltigBis,
      abrufe: sql<number>`(select count(*)::int from ${shareDownloadsTable} a where a.freigabe_id = "freigaben"."id")`,
      letzterAbruf: sql<
        string | null
      >`(select max(a.abgerufen_am) from ${shareDownloadsTable} a where a.freigabe_id = "freigaben"."id")`,
    })
    .from(shareLinksTable)
    .where(and(eq(shareLinksTable.dokumentId, dokumentId), giltNochImArchiv()))
    .orderBy(desc(shareLinksTable.erstelltAm));
  return zeilen.map((z) => ({ ...z, letzterAbruf: z.letzterAbruf ? new Date(z.letzterAbruf) : null }));
}

/** Widerruft einen gültigen geteilten Link des Dokuments; false, wenn es keinen solchen gibt */
export async function widerrufen(
  db: Database,
  dokumentId: string,
  freigabeId: string,
  akteur: string,
): Promise<boolean> {
  // Zwei gleichzeitige Widerrufe: Der zweite scheitert am Primärschlüssel und gilt als „schon widerrufen“
  return withActor(db, akteur, async (tx) => {
    const [f] = await tx
      .select({ id: shareLinksTable.id })
      .from(shareLinksTable)
      .leftJoin(shareRevocationsTable, eq(shareRevocationsTable.freigabeId, shareLinksTable.id))
      .where(
        and(
          eq(shareLinksTable.id, freigabeId),
          eq(shareLinksTable.dokumentId, dokumentId),
          eq(shareLinksTable.zweck, "teilen"),
          gt(shareLinksTable.gueltigBis, sql`now()`),
          isNull(shareRevocationsTable.freigabeId),
        ),
      );
    if (!f) return false;
    await tx.insert(shareRevocationsTable).values({ freigabeId, widerrufenVon: akteur });
    return true;
  }).catch(() => false);
}

/** Wie viele geteilte Links es gibt und wie viele gerade gelten (für die Verfahrensdokumentation) */
export async function geteiltZahlen(db: Database): Promise<{ jemals: number; aktiv: number }> {
  const [z] = await db
    .select({
      jemals: sql<number>`count(*)::int`,
      aktiv: sql<number>`(count(*) filter (where ${giltNochImArchiv()}))::int`,
    })
    .from(shareLinksTable)
    .where(eq(shareLinksTable.zweck, "teilen"));
  return { jemals: z?.jemals ?? 0, aktiv: z?.aktiv ?? 0 };
}
