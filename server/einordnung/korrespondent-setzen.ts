import { eq, sql } from "drizzle-orm";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumentKorrespondenten, korrespondenten } from "../db/schema.ts";
import { type Sicht, sichtBedingung } from "../zugang/sicht.ts";

/*
 * Korrespondent eines Dokuments setzen, ohne weitere Abhängigkeiten: Die Einordnung (server/einordnung/) nutzt das
 * auch, und ordnung.ts hängt selbst an der Einordnung.
 */

export type Korrespondent = typeof korrespondenten.$inferSelect;

/**
 * Der Korrespondent mit diesem Namen (ohne Groß- und Kleinschreibung), angelegt, falls es ihn nicht gibt; gekürzt auf
 * 300 Zeichen. Neu angelegte lernt Belegt („automatisch“) wie alle anderen.
 */
export async function korrespondentMitNamen(tx: Tx, name: string): Promise<Korrespondent> {
  const n = name.trim().slice(0, 300);
  if (!n) throw new Error("Name fehlt");
  await tx.execute(sql`insert into korrespondenten (name) values (${n}) on conflict ((lower(name))) do nothing`);
  const [k] = await tx.select().from(korrespondenten).where(sql`lower(${korrespondenten.name}) = lower(${n})`);
  return k!;
}

/**
 * Der Korrespondent mit diesem Namen (ohne Groß- und Kleinschreibung), ohne ihn anzulegen; null, wenn er nicht in der
 * Liste steht, die der Mitarbeiter sieht (korrespondentenListen in server/ordnung/korrespondenten.ts). Den das Dokument
 * documentId schon hat, sieht er dort und darf ihn stehen lassen, auch wenn er nicht in der Liste steht
 */
export async function listedCorrespondent(
  db: Datenbank | Tx,
  name: string,
  sicht?: Sicht,
  documentId?: string,
): Promise<Korrespondent | null> {
  const [k] = await db
    .select()
    .from(korrespondenten)
    .where(sql`lower(${korrespondenten.name}) = lower(${name.trim().slice(0, 300)})`);
  return k && (await isListed(db, k.id, sicht, documentId)) ? k : null;
}

/** Ob ein Korrespondent in der Liste des Mitarbeiters steht oder schon am Dokument documentId (listedCorrespondent) */
export async function isListed(db: Datenbank | Tx, id: string, sicht?: Sicht, documentId?: string): Promise<boolean> {
  if (!sicht?.bereich) return true;
  if (documentId) {
    const [current] = await db
      .select({ id: dokumentKorrespondenten.korrespondentId })
      .from(dokumentKorrespondenten)
      .where(eq(dokumentKorrespondenten.dokumentId, documentId));
    if (current?.id === id) return true;
  }
  const { nurEigeneMails, korrespondenten: allowed } = sicht.bereich;
  if (!nurEigeneMails) return !allowed.length || allowed.includes(id);
  const [used] = await db.execute(sql`
    select 1 from dokument_korrespondenten dk where dk.korrespondent_id = ${id}
       and not exists (select 1 from loeschungen l where l.dokument_id = dk.dokument_id and l.bestaetigt_am is not null)
       and ${sichtBedingung("dk.dokument_id", sicht)} limit 1`);
  return !!used;
}

/** Setzt den Korrespondenten eines Dokuments (null entfernt ihn); derselbe noch einmal ändert nichts */
export async function korrespondentSetzen(tx: Tx, dokumentId: string, korrespondentId: string | null) {
  if (korrespondentId === null) {
    await tx.delete(dokumentKorrespondenten).where(eq(dokumentKorrespondenten.dokumentId, dokumentId));
    return;
  }
  await tx
    .insert(dokumentKorrespondenten)
    .values({ dokumentId, korrespondentId })
    .onConflictDoUpdate({
      target: dokumentKorrespondenten.dokumentId,
      set: { korrespondentId, geaendertAm: sql`now()` },
      // Gleicher Korrespondent: keine Änderung, kein Eintrag im Audit-Log
      setWhere: sql`${dokumentKorrespondenten.korrespondentId} is distinct from excluded.korrespondent_id`,
    });
}
