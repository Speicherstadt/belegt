import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Note } from "../../shared/api/documents.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { notesTable, noteWithdrawalsTable } from "../db/schema.ts";

/*
 * Notizen zu einem Dokument: nur ergänzen. „Zurückziehen“ ist ein eigener Eintrag (notiz_widerrufe), der die Notiz
 * ausblendet; ändern oder löschen lehnt Postgres ab. Mit der bestätigten Löschung des Dokuments gehen Notizen und
 * Widerrufe mit (belegt_inhalt_loeschen), denn sie sind keine Unterlage, sondern Anmerkungen dazu. Das Audit-Log hält
 * jede Notiz ohne ihren Text fest, nur mit dessen SHA-256; so bleibt nachweisbar, was stand, ohne dass der Text das
 * Dokument überlebt.
 */

export const NoteInput = z.object({ text: z.string().trim().min(1).max(5000) });

/** Die Notizen eines Dokuments, die nicht zurückgezogen sind, älteste zuerst */
export async function notesFor(db: Database, documentId: string): Promise<Note[]> {
  const rows = await db
    .select({
      id: notesTable.id,
      text: notesTable.text,
      erstelltVon: notesTable.erstelltVon,
      erstelltAm: notesTable.erstelltAm,
    })
    .from(notesTable)
    .leftJoin(noteWithdrawalsTable, eq(noteWithdrawalsTable.notizId, notesTable.id))
    .where(and(eq(notesTable.dokumentId, documentId), isNull(noteWithdrawalsTable.notizId)))
    .orderBy(asc(notesTable.erstelltAm), asc(notesTable.id));
  return rows.map((n) => ({ ...n, erstelltAm: n.erstelltAm.toISOString() }));
}

export async function createNote(db: Database, documentId: string, text: string, actor: string): Promise<Note> {
  const [n] = await withActor(db, actor, (tx) =>
    tx.insert(notesTable).values({ dokumentId: documentId, text, erstelltVon: actor }).returning(),
  );
  return { id: n!.id, text: n!.text, erstelltVon: n!.erstelltVon, erstelltAm: n!.erstelltAm.toISOString() };
}

/**
 * Zieht eine Notiz zurück: wer sie geschrieben hat, oder der Inhaber (alle). false, wenn es sie (an diesem Dokument)
 * nicht gibt, sie schon zurückgezogen ist oder die Person es nicht darf.
 */
export async function withdrawNote(
  db: Database,
  {
    dokumentId: documentId,
    notizId: noteId,
    akteur: actor,
    alle: all,
  }: { dokumentId: string; notizId: string; akteur: string; alle: boolean },
): Promise<boolean> {
  return withActor(db, actor, async (tx) => {
    const [n] = await tx
      .select({ von: notesTable.erstelltVon })
      .from(notesTable)
      .where(and(eq(notesTable.id, noteId), eq(notesTable.dokumentId, documentId)));
    if (!n || (!all && n.von !== actor)) return false;
    const withdrawn = await tx
      .insert(noteWithdrawalsTable)
      .values({ notizId: noteId, widerrufenVon: actor })
      .onConflictDoNothing()
      .returning({ id: noteWithdrawalsTable.notizId });
    return withdrawn.length > 0;
  });
}

/** Bedingung für die Suche: das Dokument hat eine Notiz, die nicht zurückgezogen ist und auf die Suche passt */
export const noteMatches = (search: string) => sql`exists (
  select 1 from notizen n
   where n.dokument_id = d.id
     and not exists (select 1 from notiz_widerrufe w where w.notiz_id = n.id)
     and to_tsvector('german', n.text) @@ websearch_to_tsquery('german', ${search}))`;
