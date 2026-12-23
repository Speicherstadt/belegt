import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Deletion, ListedDeletion } from "../../shared/api/documents.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { classificationsTable, deletionsTable, documentsTable, pendingRemovalsTable } from "../db/schema.ts";

export type Loeschung = Deletion;

/** Fehler, den der Trigger belegt_loeschung_pruefen meldet (check_violation): als 409 mit seiner Meldung an den Nutzer */
export function regelVerletzt(err: unknown): string | null {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const quelle = e?.code ? e : e?.cause;
  return quelle?.code === "23514" ? (quelle.message ?? "Nicht erlaubt") : null;
}

/**
 * Beantragt die Löschung; frei Abgelegtes löscht dieselbe Person sofort (keine Pflicht, keine zweite Person nötig).
 * War das Dokument je anders eingeordnet, bestätigt eine zweite Person, wie es der Trigger verlangt.
 */
export async function beantragen(
  db: Database,
  speicher: Dateispeicher,
  dokumentId: string,
  akteur: string,
): Promise<Loeschung> {
  const arten = await db
    .select({ art: classificationsTable.art })
    .from(classificationsTable)
    .where(eq(classificationsTable.dokumentId, dokumentId));
  const frei = arten.length > 0 && arten.every((e) => e.art === "frei");
  const [neu] = await withActor(db, akteur, (tx) =>
    tx
      .insert(deletionsTable)
      .values({
        dokumentId,
        beantragtVon: akteur,
        ...(frei ? { bestaetigtVon: akteur, bestaetigtAm: new Date() } : {}),
      })
      .returning(),
  );
  if (frei) await dateiEntfernen(db, speicher, dokumentId);
  return neu!;
}

/** Bestätigt einen offenen Antrag; der Trigger lehnt ab, wenn dieselbe Person bestätigt oder die Lage sich geändert hat */
export async function bestaetigen(
  db: Database,
  speicher: Dateispeicher,
  id: string,
  akteur: string,
): Promise<Loeschung | null> {
  const [l] = await withActor(db, akteur, (tx) =>
    tx
      .update(deletionsTable)
      .set({ bestaetigtVon: akteur, bestaetigtAm: new Date() })
      .where(and(eq(deletionsTable.id, id), isNull(deletionsTable.bestaetigtAm)))
      .returning(),
  );
  if (l) await dateiEntfernen(db, speicher, l.dokumentId);
  return l ?? null;
}

export async function zurueckziehen(db: Database, id: string, akteur: string): Promise<boolean> {
  const zeilen = await withActor(db, akteur, (tx) =>
    tx
      .delete(deletionsTable)
      .where(and(eq(deletionsTable.id, id), isNull(deletionsTable.bestaetigtAm)))
      .returning({ id: deletionsTable.id }),
  );
  return zeilen.length > 0;
}

export async function fuerDokument(db: Database, dokumentId: string): Promise<Loeschung | null> {
  const [l] = await db.select().from(deletionsTable).where(eq(deletionsTable.dokumentId, dokumentId));
  return l ?? null;
}

export async function listen(db: Database): Promise<ListedDeletion[]> {
  return db
    .select({
      id: deletionsTable.id,
      dokumentId: deletionsTable.dokumentId,
      dateiname: documentsTable.dateiname,
      beantragtVon: deletionsTable.beantragtVon,
      beantragtAm: deletionsTable.beantragtAm,
      bestaetigtVon: deletionsTable.bestaetigtVon,
      bestaetigtAm: deletionsTable.bestaetigtAm,
    })
    .from(deletionsTable)
    .innerJoin(documentsTable, eq(documentsTable.id, deletionsTable.dokumentId))
    .orderBy(desc(deletionsTable.beantragtAm));
}

/**
 * Entfernt die Datei nach der bestätigten Löschung, außer ein anderes, nicht gelöschtes Dokument hat denselben Inhalt
 * (gleicher Hash, eine Datei). Läuft nach dem Commit: Scheitert es, liegt die Datei noch da, gelöscht ist sie trotzdem.
 */
async function dateiEntfernen(db: Database, speicher: Dateispeicher, dokumentId: string): Promise<void> {
  const [d] = await db
    .select({ sha256: documentsTable.sha256 })
    .from(documentsTable)
    .where(eq(documentsTable.id, dokumentId));
  if (!d) return;
  const [andere] = await db.execute<{ n: string }>(sql`
    select count(*) as n from dokumente x
     where x.sha256 = ${d.sha256} and x.id <> ${dokumentId}
       and not exists (select 1 from loeschungen l where l.dokument_id = x.id and l.bestaetigt_am is not null)`);
  if (Number(andere?.n ?? 0) > 0) return;
  // Die Löschung steht in der Datenbank; lehnt der Speicher ab (S3: noch gesperrt), bleibt die Datei bis zum Ende der
  // Sperre liegen, ohne dass die bestätigte Löschung scheitert, und der Worker versucht es wieder (entfernenNachholen).
  // Ausliefern tut Belegt sie ohnehin nicht mehr (410).
  await speicher.entfernen(d.sha256).catch(async (err) => {
    console.error(`Datei ${d.sha256} nicht entfernt: ${err instanceof Error ? err.message : err}`);
    await db.insert(pendingRemovalsTable).values({ sha256: d.sha256 }).onConflictDoNothing();
  });
}

/**
 * Entfernt, was der Speicher nach einer bestätigten Löschung noch nicht entfernen durfte. Kam derselbe Inhalt inzwischen
 * als neues Dokument dazu, bleibt die Datei und der Eintrag entfällt.
 */
export async function entfernenNachholen(db: Database, speicher: Dateispeicher, { stapel = 100 } = {}) {
  const offen = await db
    .select({ sha256: pendingRemovalsTable.sha256 })
    .from(pendingRemovalsTable)
    .orderBy(pendingRemovalsTable.seit)
    .limit(stapel);
  let entfernt = 0;
  let fehler: string | null = null;
  for (const { sha256 } of offen) {
    try {
      const [andere] = await db.execute<{ n: string }>(sql`
        select count(*) as n from dokumente x
         where x.sha256 = ${sha256}
           and not exists (select 1 from loeschungen l where l.dokument_id = x.id and l.bestaetigt_am is not null)`);
      if (Number(andere?.n ?? 0) === 0) {
        await speicher.entfernen(sha256);
        entfernt++;
      }
      await db.delete(pendingRemovalsTable).where(eq(pendingRemovalsTable.sha256, sha256));
    } catch (err) {
      fehler = err instanceof Error ? err.message : String(err);
      // Hinten anstellen, damit lange gesperrte Dateien den Stapel nicht für die übrigen belegen
      await db
        .update(pendingRemovalsTable)
        .set({ seit: new Date() })
        .where(eq(pendingRemovalsTable.sha256, sha256))
        .catch(() => {});
    }
  }
  return { entfernt, fehler };
}

/** Bedingung: Dokument ist nicht (bestätigt) gelöscht; d ist die Zeile aus dokumente */
export const nichtGeloescht = sql`not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;
