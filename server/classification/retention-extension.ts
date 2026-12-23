import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { verlaengerungen } from "../db/schema.ts";
import { currentClassification } from "./classification.ts";

/*
 * Verlängerte Aufbewahrung je Dokument (docs/fristen.md): „mindestens bis“ oder „bis auf Weiteres“, etwa bis ein
 * Vertrag endet. Sie verlängert die Frist der Einordnung nur; § 147 Abs. 4 AO (Fristbeginn mit dem Schluss des
 * Kalenderjahres der Entstehung) bleibt unberührt. Ob eine Verlängerung gilt und ob gelöscht werden darf, entscheiden
 * die Trigger aus drizzle/0061_verlaengerungen.sql, nicht dieser Code.
 */

// Postgres kennt kein Jahr 0, und Belegt nimmt wie bei der Einordnung nur Jahre ab 1000 an (shared/retention.ts)
const Day = z.iso.date().refine((d) => d >= "1000-01-01");

export const ExtensionInput = z.discriminatedUnion("art", [
  /** Mindestens bis zu diesem Tag; er muss nach dem Fristende der Einordnung liegen */
  z.object({ art: z.literal("bis"), bis: Day }),
  /** Bis auf Weiteres, etwa solange ein Vertrag läuft */
  z.object({ art: z.literal("unbefristet") }),
  /** Aufheben: Es gilt wieder nur die Frist der Einordnung */
  z.object({ art: z.literal("keine") }),
]);
export type ExtensionInput = z.infer<typeof ExtensionInput>;

export type Extension = typeof verlaengerungen.$inferSelect;

/** Neue Zeile; die Regeln (nur verlängern, nicht nach der Löschung) prüft der Trigger und meldet check_violation */
export async function extendRetention(
  db: Datenbank,
  documentId: string,
  input: ExtensionInput,
  actor: string,
): Promise<Extension> {
  const [created] = await mitAkteur(db, actor, (tx) =>
    tx
      .insert(verlaengerungen)
      .values({
        dokumentId: documentId,
        bis: input.art === "bis" ? input.bis : null,
        unbefristet: input.art === "unbefristet",
      })
      .returning(),
  );
  return created!;
}

/** Die geltende Verlängerung; null ohne Verlängerung oder nach dem Aufheben */
export async function currentExtension(db: Datenbank, documentId: string): Promise<Extension | null> {
  const [v] = await db
    .select()
    .from(verlaengerungen)
    .where(eq(verlaengerungen.dokumentId, documentId))
    .orderBy(desc(verlaengerungen.erstelltAm), desc(verlaengerungen.id))
    .limit(1);
  return v && (v.unbefristet || v.bis) ? v : null;
}

/** Einordnung und Verlängerung, wie die Dokumentseite sie braucht */
export const retentionState = async (db: Datenbank, documentId: string) => ({
  einordnung: await currentClassification(db, documentId),
  verlaengerung: await currentExtension(db, documentId),
});

/**
 * SQL: bis wann ein Dokument aufbewahrt wird, das spätere Ende aus Frist und Verlängerung ('infinity' bei „bis auf
 * Weiteres“, NULL bei freier Ablage ohne Verlängerung); d ist die Zeile aus dokumente, e ihre neueste Einordnung
 */
export const keptUntil = sql`greatest(e.frist_bis, belegt_verlaengert_bis(d.id))`;

/** SQL: keine Verlängerung steht am Tag `heute` einer Löschung im Weg; d ist die Zeile aus dokumente */
export const extensionOver = (today: string) => sql`coalesce(belegt_verlaengert_bis(d.id) < ${today}::date, true)`;
