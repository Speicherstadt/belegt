import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { DeadlineEntry, Start } from "../../shared/api/start.ts";
import type { Angemeldet } from "../auth.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { runWithoutJit } from "../db/run-without-jit.ts";
import { quellen, startKacheln } from "../db/schema.ts";
import { keptUntil } from "../einordnung/retention-extension.ts";
import { missingMails } from "../mail/missing-mails.ts";
import { laeufeListen as listImportRuns } from "../paperless/laeufe.ts";
import { sichtBedingung as scopeCondition, sichtVon as scopeOf } from "../zugang/sicht.ts";

/*
 * Zahlen für die Startseite (docs/eingang.md#startseite). Gelöschte Dokumente zählen nirgends als aktiv. Der Prüfer
 * bekommt nur, was in seinem Zeitraum liegt, und nichts zu Fristen, Löschanträgen, Sperren, Quellen und Speicher,
 * die er auch sonst nicht sieht. Kette und Zeitstempel holt die Oberfläche aus /api/pruefung und /api/zeitstempel.
 */

export type { Start };

const isDeleted = sql`exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;

/** Die Zahlen der Startseite für einen Zugang; heute ist der Tag in Deutschland (JJJJ-MM-TT) */
export async function startCounts(
  db: Datenbank,
  user: Pick<Angemeldet, "id" | "role" | "zeitraum" | "sichtbereich">,
  {
    today,
    inboxFolder = false,
    disk,
  }: { today: string; inboxFolder?: boolean; disk?: { gesamt: number; frei: number } },
): Promise<Start> {
  const scope = scopeOf(user);
  const [counts] = await runWithoutJit<{
    gesamt: string;
    eingang: string;
    dieses_jahr: string;
    vorjahr: string;
    fristen: string;
    verlauf: string[];
  }>(
    db,
    sql`
    with aktiv as (
      select d.id, d.eingegangen_am, e.id as einordnung, ${keptUntil} as frist_bis
        from dokumente d
        left join lateral (select x.id, x.frist_bis from einordnungen x where x.dokument_id = d.id
                            order by x.erstellt_am desc, x.id desc limit 1) e on true
       where not ${isDeleted} and ${scopeCondition("d.id", scope)}
    )
    select count(*) as gesamt,
           count(*) filter (where einordnung is null) as eingang,
           count(*) filter (where (eingegangen_am at time zone 'Europe/Berlin')::date
                                  >= date_trunc('year', ${today}::date)::date) as dieses_jahr,
           count(*) filter (where (eingegangen_am at time zone 'Europe/Berlin')::date
                                  between (date_trunc('year', ${today}::date) - interval '1 year')::date
                                      and (${today}::date - interval '1 year')::date) as vorjahr,
           (select array_agg(n order by monat) from (
              select m.monat, count(a.id) as n
                from generate_series(date_trunc('month', ${today}::date) - interval '11 months',
                                     date_trunc('month', ${today}::date), interval '1 month') m(monat)
                left join aktiv a on date_trunc('month', a.eingegangen_am at time zone 'Europe/Berlin') = m.monat
               group by m.monat) v) as verlauf,
           count(*) filter (where frist_bis between ${today}::date and ${today}::date + 90) as fristen
      from aktiv`,
  );
  const base: Start = {
    eingang: Number(counts?.eingang ?? 0),
    gesamt: Number(counts?.gesamt ?? 0),
    diesesJahr: Number(counts?.dieses_jahr ?? 0),
    vorjahr: Number(counts?.vorjahr ?? 0),
    verlauf: (counts?.verlauf ?? []).map(Number),
  };
  if (scope) return base;
  const [upcoming, operations, mailboxes, folders, runs, missing] = await Promise.all([
    upcomingDeadlines(db, today),
    operationsCounts(db),
    db
      .select({
        id: quellen.id,
        name: quellen.name,
        art: quellen.art,
        aktiv: quellen.aktiv,
        letzterAbruf: quellen.letzterAbruf,
        letzterFehler: quellen.letzterFehler,
      })
      .from(quellen)
      .orderBy(asc(quellen.erstelltAm)),
    inboxFolder
      ? db.execute<{ zuletzt: Date | null }>(
          sql`select max(eingegangen_am) as zuletzt from dokumente where quelle = 'ordner'`,
        )
      : null,
    listImportRuns(db, { limit: 1 }),
    missingMails(db),
  ]);
  const run = runs[0];
  return {
    ...base,
    fristen: { anzahl: Number(counts?.fristen ?? 0), naechste: upcoming },
    ...operations,
    speicher: { ...operations.speicher, ...(disk ? { datentraeger: disk } : {}) },
    quellen: {
      postfaecher: mailboxes.map((p) => ({
        ...p,
        letzterAbruf: p.letzterAbruf?.toISOString() ?? null,
        refusedMails: missing.get(p.id) ?? 0,
      })),
      ordner: folders ? { letzterEingang: iso(folders[0]?.zuletzt ?? null) } : null,
      paperless: run
        ? {
            status: run.status,
            fehler: run.fehler,
            uebernommen: run.uebernommen,
            zeitpunkt: run.beendetAm ?? run.begonnenAm ?? run.erstelltAm,
          }
        : null,
    },
  };
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

async function upcomingDeadlines(db: Datenbank, today: string): Promise<DeadlineEntry[]> {
  const rows = await db.execute<{
    id: string;
    asn: string;
    titel: string | null;
    dateiname: string | null;
    frist_bis: string;
  }>(sql`
    select d.id, a.nummer as asn, e.titel, d.dateiname, ${keptUntil}::text as frist_bis
      from dokumente d
      join archivnummern a on a.dokument_id = d.id
      join lateral (select x.titel, x.frist_bis from einordnungen x where x.dokument_id = d.id
                     order by x.erstellt_am desc, x.id desc limit 1) e on true
     where not ${isDeleted} and ${keptUntil} between ${today}::date and ${today}::date + 90
     order by ${keptUntil}, a.nummer
     limit 5`);
  return [...rows].map((r) => ({
    id: r.id,
    asn: Number(r.asn),
    titel: r.titel,
    dateiname: r.dateiname,
    fristBis: r.frist_bis,
  }));
}

/** Offene Löschanträge, Sperren mit den Dokumenten darin, Größe der Originale */
async function operationsCounts(db: Datenbank): Promise<{
  loeschantraege: number;
  sperren: { aktiv: number; dokumente: number };
  speicher: { bytes: number; dateien: number };
}> {
  const [r] = await db.execute<{
    antraege: string;
    sperren: string;
    gesperrt: string;
    bytes: string | null;
    dateien: string;
  }>(sql`
    select (select count(*) from loeschungen where bestaetigt_am is null) as antraege,
           (select count(*) from sperren where aufgehoben_am is null) as sperren,
           (select count(*) from dokumente d
              join lateral (select x.entstanden from einordnungen x where x.dokument_id = d.id
                             order by x.erstellt_am desc, x.id desc limit 1) e on true
             where not ${isDeleted}
               and exists (select 1 from sperren s where s.aufgehoben_am is null
                              and e.entstanden between s.von and s.bis)) as gesperrt,
           (select sum(groesse) from (select distinct on (d.sha256) d.groesse from dokumente d
                                       where not ${isDeleted}) f) as bytes,
           (select count(distinct d.sha256) from dokumente d where not ${isDeleted}) as dateien`);
  return {
    loeschantraege: Number(r?.antraege ?? 0),
    sperren: { aktiv: Number(r?.sperren ?? 0), dokumente: Number(r?.gesperrt ?? 0) },
    speicher: { bytes: Number(r?.bytes ?? 0), dateien: Number(r?.dateien ?? 0) },
  };
}

/* Kacheln aus gespeicherten Ansichten: je Zugang eine Liste in Reihenfolge */

export const TilesInput = z.object({ ansichten: z.array(z.uuid()).max(12) });

/** Die Ansichten, die ein Zugang auf seiner Startseite zeigt, in Reihenfolge; nur solche, die er (noch) sieht */
export async function listTiles(db: Datenbank, user: Angemeldet): Promise<string[]> {
  const rows = await db.execute<{ ansicht_id: string }>(sql`
    select k.ansicht_id from start_kacheln k
      join gespeicherte_ansichten a on a.id = k.ansicht_id
     where k.besitzer = ${user.id}
       and (a.besitzer = ${user.id} or (a.fuer_alle and ${user.role !== "pruefer"}))
     order by k.reihenfolge`);
  return [...rows].map((z) => z.ansicht_id);
}

/**
 * Ersetzt die Kacheln eines Zugangs. Jede Ansicht muss er sehen dürfen (eigene oder für alle, nicht für den Prüfer);
 * sonst false und nichts ändert sich. Nur Unterschiede kommen ins Audit-Log.
 */
export async function setTiles(db: Datenbank, user: Angemeldet, ids: string[], actor: string) {
  const unique = [...new Set(ids)];
  return mitAkteur(db, actor, async (tx) => {
    if (unique.length) {
      const [r] = await tx.execute<{ n: string }>(sql`
        select count(*) as n from gespeicherte_ansichten a
         where a.id = any(array[${sql.join(
           unique.map((id) => sql`${id}`),
           sql`, `,
         )}]::uuid[])
           and (a.besitzer = ${user.id} or (a.fuer_alle and ${user.role !== "pruefer"}))`);
      if (Number(r?.n) !== unique.length) return false;
    }
    const previous = await tx.select().from(startKacheln).where(eq(startKacheln.besitzer, user.id));
    for (const k of previous)
      if (!unique.includes(k.ansichtId))
        await tx
          .delete(startKacheln)
          .where(and(eq(startKacheln.besitzer, user.id), eq(startKacheln.ansichtId, k.ansichtId)));
    for (const [position, viewId] of unique.entries()) {
      const existing = previous.find((k) => k.ansichtId === viewId);
      if (!existing)
        await tx.insert(startKacheln).values({ besitzer: user.id, ansichtId: viewId, reihenfolge: position });
      else if (existing.reihenfolge !== position)
        await tx
          .update(startKacheln)
          .set({ reihenfolge: position })
          .where(and(eq(startKacheln.besitzer, user.id), eq(startKacheln.ansichtId, viewId)));
    }
    return true;
  });
}
