import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Deletion, ListedDeletion } from "../../shared/api/documents.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumente, einordnungen, loeschungen, offeneEntfernungen } from "../db/schema.ts";

/** Fehler, den der Trigger belegt_loeschung_pruefen meldet (check_violation): als 409 mit seiner Meldung an den Nutzer */
export function constraintViolationMessage(err: unknown): string | null {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const errorSource = e?.code ? e : e?.cause;
  return errorSource?.code === "23514" ? (errorSource.message ?? "Nicht erlaubt") : null;
}

/**
 * Beantragt die Löschung; frei Abgelegtes löscht dieselbe Person sofort (keine Pflicht, keine zweite Person nötig).
 * War das Dokument je anders eingeordnet, bestätigt eine zweite Person, wie es der Trigger verlangt.
 */
export async function requestDeletion(
  db: Datenbank,
  storage: Dateispeicher,
  documentId: string,
  actor: string,
): Promise<Deletion> {
  const kinds = await db
    .select({ art: einordnungen.art })
    .from(einordnungen)
    .where(eq(einordnungen.dokumentId, documentId));
  const freelyArchived = kinds.length > 0 && kinds.every((e) => e.art === "frei");
  const [created] = await mitAkteur(db, actor, (tx) =>
    tx
      .insert(loeschungen)
      .values({
        dokumentId: documentId,
        beantragtVon: actor,
        ...(freelyArchived ? { bestaetigtVon: actor, bestaetigtAm: new Date() } : {}),
      })
      .returning(),
  );
  if (freelyArchived) await removeOriginal(db, storage, documentId);
  return created!;
}

/** Bestätigt einen offenen Antrag; der Trigger lehnt ab, wenn dieselbe Person bestätigt oder die Lage sich geändert hat */
export async function confirmDeletion(
  db: Datenbank,
  storage: Dateispeicher,
  id: string,
  actor: string,
): Promise<Deletion | null> {
  const [l] = await mitAkteur(db, actor, (tx) =>
    tx
      .update(loeschungen)
      .set({ bestaetigtVon: actor, bestaetigtAm: new Date() })
      .where(and(eq(loeschungen.id, id), isNull(loeschungen.bestaetigtAm)))
      .returning(),
  );
  if (l) await removeOriginal(db, storage, l.dokumentId);
  return l ?? null;
}

export async function withdrawDeletionRequest(db: Datenbank, id: string, actor: string): Promise<boolean> {
  const rows = await mitAkteur(db, actor, (tx) =>
    tx
      .delete(loeschungen)
      .where(and(eq(loeschungen.id, id), isNull(loeschungen.bestaetigtAm)))
      .returning({ id: loeschungen.id }),
  );
  return rows.length > 0;
}

export async function deletionForDocument(db: Datenbank, documentId: string): Promise<Deletion | null> {
  const [l] = await db.select().from(loeschungen).where(eq(loeschungen.dokumentId, documentId));
  return l ?? null;
}

export async function listDeletions(db: Datenbank): Promise<ListedDeletion[]> {
  return db
    .select({
      id: loeschungen.id,
      dokumentId: loeschungen.dokumentId,
      dateiname: dokumente.dateiname,
      beantragtVon: loeschungen.beantragtVon,
      beantragtAm: loeschungen.beantragtAm,
      bestaetigtVon: loeschungen.bestaetigtVon,
      bestaetigtAm: loeschungen.bestaetigtAm,
    })
    .from(loeschungen)
    .innerJoin(dokumente, eq(dokumente.id, loeschungen.dokumentId))
    .orderBy(desc(loeschungen.beantragtAm));
}

/**
 * Entfernt die Datei nach der bestätigten Löschung, außer ein anderes, nicht gelöschtes Dokument hat denselben Inhalt
 * (gleicher Hash, eine Datei). Läuft nach dem Commit: Scheitert es, liegt die Datei noch da, gelöscht ist sie trotzdem.
 */
async function removeOriginal(db: Datenbank, storage: Dateispeicher, documentId: string): Promise<void> {
  const [d] = await db.select({ sha256: dokumente.sha256 }).from(dokumente).where(eq(dokumente.id, documentId));
  if (!d) return;
  const [otherReferences] = await db.execute<{ n: string }>(sql`
    select count(*) as n from dokumente x
     where x.sha256 = ${d.sha256} and x.id <> ${documentId}
       and not exists (select 1 from loeschungen l where l.dokument_id = x.id and l.bestaetigt_am is not null)`);
  if (Number(otherReferences?.n ?? 0) > 0) return;
  // Die Löschung steht in der Datenbank; lehnt der Speicher ab (S3: noch gesperrt), bleibt die Datei bis zum Ende der
  // Sperre liegen, ohne dass die bestätigte Löschung scheitert, und der Worker versucht es wieder (retryOriginalRemovals).
  // Ausliefern tut Belegt sie ohnehin nicht mehr (410).
  await storage.entfernen(d.sha256).catch(async (err) => {
    console.error(`Datei ${d.sha256} nicht entfernt: ${err instanceof Error ? err.message : err}`);
    await db.insert(offeneEntfernungen).values({ sha256: d.sha256 }).onConflictDoNothing();
  });
}

/**
 * Entfernt, was der Speicher nach einer bestätigten Löschung noch nicht entfernen durfte. Kam derselbe Inhalt inzwischen
 * als neues Dokument dazu, bleibt die Datei und der Eintrag entfällt.
 */
export async function retryOriginalRemovals(db: Datenbank, storage: Dateispeicher, { batchSize = 100 } = {}) {
  const pending = await db
    .select({ sha256: offeneEntfernungen.sha256 })
    .from(offeneEntfernungen)
    .orderBy(offeneEntfernungen.seit)
    .limit(batchSize);
  let removed = 0;
  let error: string | null = null;
  for (const { sha256 } of pending) {
    try {
      const [otherReferences] = await db.execute<{ n: string }>(sql`
        select count(*) as n from dokumente x
         where x.sha256 = ${sha256}
           and not exists (select 1 from loeschungen l where l.dokument_id = x.id and l.bestaetigt_am is not null)`);
      if (Number(otherReferences?.n ?? 0) === 0) {
        await storage.entfernen(sha256);
        removed++;
      }
      await db.delete(offeneEntfernungen).where(eq(offeneEntfernungen.sha256, sha256));
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      // Hinten anstellen, damit lange gesperrte Dateien den Stapel nicht für die übrigen belegen
      await db
        .update(offeneEntfernungen)
        .set({ seit: new Date() })
        .where(eq(offeneEntfernungen.sha256, sha256))
        .catch(() => {});
    }
  }
  return { removed, error };
}

/** Bedingung: Dokument ist nicht (bestätigt) gelöscht; d ist die Zeile aus dokumente */
export const isNotDeleted = sql`not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;
