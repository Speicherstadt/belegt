import { eq, sql } from "drizzle-orm";
import type { Tx } from "../db/akteur.ts";
import { dokumentKorrespondenten, korrespondenten } from "../db/schema.ts";

/*
 * Korrespondent eines Dokuments setzen, ohne weitere Abhängigkeiten: Die Einordnung (server/classification/) nutzt das
 * auch, und ordnung.ts hängt selbst an der Einordnung.
 */

export type Correspondent = typeof korrespondenten.$inferSelect;

/**
 * Der Korrespondent mit diesem Namen (ohne Groß- und Kleinschreibung), angelegt, falls es ihn nicht gibt; gekürzt auf
 * 300 Zeichen. Neu angelegte lernt Belegt („automatisch“) wie alle anderen.
 */
export async function correspondentByName(tx: Tx, name: string): Promise<Correspondent> {
  const n = name.trim().slice(0, 300);
  if (!n) throw new Error("Name fehlt");
  await tx.execute(sql`insert into korrespondenten (name) values (${n}) on conflict ((lower(name))) do nothing`);
  const [k] = await tx.select().from(korrespondenten).where(sql`lower(${korrespondenten.name}) = lower(${n})`);
  return k!;
}

/** Der Korrespondent mit diesem Namen (ohne Groß- und Kleinschreibung), ohne ihn anzulegen; null, wenn es ihn nicht gibt */
export async function findCorrespondentByName(tx: Tx, name: string): Promise<Correspondent | null> {
  const [k] = await tx
    .select()
    .from(korrespondenten)
    .where(sql`lower(${korrespondenten.name}) = lower(${name.trim().slice(0, 300)})`);
  return k ?? null;
}

/** Setzt den Korrespondenten eines Dokuments (null entfernt ihn); derselbe noch einmal ändert nichts */
export async function setCorrespondent(tx: Tx, documentId: string, correspondentId: string | null) {
  if (correspondentId === null) {
    await tx.delete(dokumentKorrespondenten).where(eq(dokumentKorrespondenten.dokumentId, documentId));
    return;
  }
  await tx
    .insert(dokumentKorrespondenten)
    .values({ dokumentId: documentId, korrespondentId: correspondentId })
    .onConflictDoUpdate({
      target: dokumentKorrespondenten.dokumentId,
      set: { korrespondentId: correspondentId, geaendertAm: sql`now()` },
      // Gleicher Korrespondent: keine Änderung, kein Eintrag im Audit-Log
      setWhere: sql`${dokumentKorrespondenten.korrespondentId} is distinct from excluded.korrespondent_id`,
    });
}
