import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { and, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { Deletion, ListedDeletion } from "../../shared/api/documents.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumente, einordnungen, loeschungen, offeneEntfernungen } from "../db/schema.ts";
import { hashSperren } from "../speicher/file-locks.ts";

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
  db: Datenbank,
  speicher: Dateispeicher,
  dokumentId: string,
  akteur: string,
): Promise<Loeschung> {
  const arten = await db
    .select({ art: einordnungen.art })
    .from(einordnungen)
    .where(eq(einordnungen.dokumentId, dokumentId));
  const frei = arten.length > 0 && arten.every((e) => e.art === "frei");
  const { neu, sha256 } = await mitAkteur(db, akteur, async (tx) => {
    const datei = frei ? await dateiVormerken(tx, eq(dokumente.id, dokumentId)) : null;
    const [zeile] = await tx
      .insert(loeschungen)
      .values({
        dokumentId,
        beantragtVon: akteur,
        ...(frei ? { bestaetigtVon: akteur, bestaetigtAm: new Date() } : {}),
      })
      .returning();
    return { neu: zeile!, sha256: datei };
  });
  if (sha256) await dateiEntfernen(db, speicher, sha256);
  return neu;
}

/** Bestätigt einen offenen Antrag; der Trigger lehnt ab, wenn dieselbe Person bestätigt oder die Lage sich geändert hat */
export async function bestaetigen(
  db: Datenbank,
  speicher: Dateispeicher,
  id: string,
  akteur: string,
): Promise<Loeschung | null> {
  const offen = and(eq(loeschungen.id, id), isNull(loeschungen.bestaetigtAm));
  const { l, sha256 } = await mitAkteur(db, akteur, async (tx) => {
    const datei = await dateiVormerken(
      tx,
      inArray(dokumente.id, tx.select({ id: loeschungen.dokumentId }).from(loeschungen).where(offen)),
    );
    const [zeile] = await tx
      .update(loeschungen)
      .set({ bestaetigtVon: akteur, bestaetigtAm: new Date() })
      .where(offen)
      .returning();
    return { l: zeile, sha256: datei };
  });
  if (l && sha256) await dateiEntfernen(db, speicher, sha256);
  return l ?? null;
}

export async function zurueckziehen(db: Datenbank, id: string, akteur: string): Promise<boolean> {
  const zeilen = await mitAkteur(db, akteur, (tx) =>
    tx
      .delete(loeschungen)
      .where(and(eq(loeschungen.id, id), isNull(loeschungen.bestaetigtAm)))
      .returning({ id: loeschungen.id }),
  );
  return zeilen.length > 0;
}

export async function fuerDokument(db: Datenbank, dokumentId: string): Promise<Loeschung | null> {
  const [l] = await db.select().from(loeschungen).where(eq(loeschungen.dokumentId, dokumentId));
  return l ?? null;
}

export async function listen(db: Datenbank): Promise<ListedDeletion[]> {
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
 * Merkt in der Transaktion der Löschung vor, dass die Datei des Dokuments zu entfernen ist: So holt der Worker es nach,
 * wenn der Prozess danach endet. Zuerst die Sperre der Datei, vor der ersten Zeile (server/speicher/file-locks.ts).
 */
async function dateiVormerken(tx: Tx, dokument: SQL): Promise<string | null> {
  const [d] = await tx.select({ sha256: dokumente.sha256 }).from(dokumente).where(dokument);
  if (!d) return null;
  await hashSperren(tx, d.sha256);
  await tx.insert(offeneEntfernungen).values(d).onConflictDoNothing();
  return d.sha256;
}

/**
 * Entfernt eine vorgemerkte Datei, außer ein nicht gelöschtes Dokument hat denselben Inhalt (gleicher Hash, eine Datei),
 * und streicht den Eintrag; true, wenn sie entfernt ist. Unter der Sperre des Hashs, damit keine Aufnahme dazwischen
 * auf die Datei zählt; die Hash-Kette bleibt frei. Hält jemand die Sperre lange, bleibt der Eintrag für später.
 */
async function vorgemerkteEntfernen(db: Datenbank, speicher: Dateispeicher, sha256: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '30s'`);
    await hashSperren(tx, sha256);
    const [andere] = await tx.execute<{ n: string }>(sql`
      select count(*) as n from dokumente x
       where x.sha256 = ${sha256}
         and not exists (select 1 from loeschungen l where l.dokument_id = x.id and l.bestaetigt_am is not null)`);
    const gebraucht = Number(andere?.n ?? 0) > 0;
    if (!gebraucht) await speicher.entfernen(sha256);
    await tx.delete(offeneEntfernungen).where(eq(offeneEntfernungen.sha256, sha256));
    return !gebraucht;
  });
}

/**
 * Entfernt die Datei nach dem Commit der Löschung. Lehnt der Speicher ab (S3: noch gesperrt), bleibt die Datei bis zum
 * Ende der Sperre liegen, ohne dass die bestätigte Löschung scheitert, und der Worker versucht es wieder
 * (entfernenNachholen). Ausliefern tut Belegt sie ohnehin nicht mehr (410).
 */
async function dateiEntfernen(db: Datenbank, speicher: Dateispeicher, sha256: string): Promise<void> {
  await vorgemerkteEntfernen(db, speicher, sha256).catch((err) =>
    console.error(`Datei ${sha256} nicht entfernt: ${err instanceof Error ? err.message : err}`),
  );
}

/**
 * Entfernt, was nach einer bestätigten Löschung noch im Speicher liegt, weil er es noch nicht durfte oder der Prozess
 * vorher endete. Kam derselbe Inhalt inzwischen als neues Dokument dazu, bleibt die Datei und der Eintrag entfällt.
 */
export async function entfernenNachholen(db: Datenbank, speicher: Dateispeicher, { stapel = 100 } = {}) {
  const offen = await db
    .select({ sha256: offeneEntfernungen.sha256 })
    .from(offeneEntfernungen)
    .orderBy(offeneEntfernungen.seit)
    .limit(stapel);
  const ergebnis = { entfernt: 0, fehler: null as string | null };
  for (const { sha256 } of offen) {
    try {
      if (await vorgemerkteEntfernen(db, speicher, sha256)) ergebnis.entfernt++;
    } catch (err) {
      ergebnis.fehler = err instanceof Error ? err.message : String(err);
      // Hinten anstellen, damit lange gesperrte Dateien den Stapel nicht für die übrigen belegen
      await db
        .update(offeneEntfernungen)
        .set({ seit: new Date() })
        .where(eq(offeneEntfernungen.sha256, sha256))
        .catch(() => {});
    }
  }
  return ergebnis;
}

/** Bedingung: Dokument ist nicht (bestätigt) gelöscht; d ist die Zeile aus dokumente */
export const nichtGeloescht = sql`not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;
