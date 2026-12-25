import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Note } from "../../shared/api/documents.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { notizen, notizWiderrufe } from "../db/schema.ts";

/*
 * Notizen zu einem Dokument: nur ergänzen. „Zurückziehen“ ist ein eigener Eintrag (notiz_widerrufe), der die Notiz
 * ausblendet; ändern oder löschen lehnt Postgres ab. Mit der bestätigten Löschung des Dokuments gehen Notizen und
 * Widerrufe mit (belegt_inhalt_loeschen), denn sie sind keine Unterlage, sondern Anmerkungen dazu. Das Audit-Log hält
 * jede Notiz ohne ihren Text fest, nur mit dessen SHA-256; so bleibt nachweisbar, was stand, ohne dass der Text das
 * Dokument überlebt.
 */

export const NoteInput = z.object({ text: z.string().trim().min(1).max(5000) });

/** Die Notizen eines Dokuments, die nicht zurückgezogen sind, älteste zuerst */
export async function notesFor(db: Datenbank, documentId: string): Promise<Note[]> {
  const rows = await db
    .select({ id: notizen.id, text: notizen.text, erstelltVon: notizen.erstelltVon, erstelltAm: notizen.erstelltAm })
    .from(notizen)
    .leftJoin(notizWiderrufe, eq(notizWiderrufe.notizId, notizen.id))
    .where(and(eq(notizen.dokumentId, documentId), isNull(notizWiderrufe.notizId)))
    .orderBy(asc(notizen.erstelltAm), asc(notizen.id));
  return rows.map((n) => ({ ...n, erstelltAm: n.erstelltAm.toISOString() }));
}

export async function createNote(db: Datenbank, documentId: string, text: string, actor: string): Promise<Note> {
  const [n] = await mitAkteur(db, actor, (tx) =>
    tx.insert(notizen).values({ dokumentId: documentId, text, erstelltVon: actor }).returning(),
  );
  return { id: n!.id, text: n!.text, erstelltVon: n!.erstelltVon, erstelltAm: n!.erstelltAm.toISOString() };
}

/**
 * Zieht eine Notiz zurück: wer sie geschrieben hat, oder der Inhaber (alle). false, wenn es sie (an diesem Dokument)
 * nicht gibt, sie schon zurückgezogen ist oder die Person es nicht darf.
 */
export async function withdrawNote(
  db: Datenbank,
  {
    dokumentId: documentId,
    notizId: noteId,
    akteur: actor,
    alle: all,
  }: { dokumentId: string; notizId: string; akteur: string; alle: boolean },
): Promise<boolean> {
  return mitAkteur(db, actor, async (tx) => {
    const [n] = await tx
      .select({ von: notizen.erstelltVon })
      .from(notizen)
      .where(and(eq(notizen.id, noteId), eq(notizen.dokumentId, documentId)));
    if (!n || (!all && n.von !== actor)) return false;
    const withdrawn = await tx
      .insert(notizWiderrufe)
      .values({ notizId: noteId, widerrufenVon: actor })
      .onConflictDoNothing()
      .returning({ id: notizWiderrufe.notizId });
    return withdrawn.length > 0;
  });
}

/** IDs der Dokumente mit einer Notiz, die nicht zurückgezogen ist und auf die Suche passt */
export const noteMatchIds = (search: string) => sql`select n.dokument_id from notizen n
   where not exists (select 1 from notiz_widerrufe w where w.notiz_id = n.id)
     and to_tsvector('german', n.text) @@ websearch_to_tsquery('german', ${search})`;
