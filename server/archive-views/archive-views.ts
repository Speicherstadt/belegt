import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { SavedView } from "../../shared/api/start.ts";
import { normalizeParams } from "../../shared/archive-view.ts";
import type { AuthenticatedUser } from "../auth.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { savedViewsTable } from "../db/schema.ts";

/*
 * Gespeicherte Ansichten des Archivs (docs/suche.md#gespeicherte-ansichten): Suche und Filter unter einem Namen, je
 * Zugang. Der Inhaber kann eine Ansicht für alle freigeben; die Steuerberatung sieht sie, der Prüfer nicht, er sieht
 * nur seine eigenen (die Liste zeigt ihm ohnehin nur seinen Zeitraum). Ansichten sind Einstellungen: löschen geht,
 * jede Änderung steht im Audit-Log. Programme mit Token haben keine Ansichten.
 */

const ViewName = z.string().trim().min(1).max(100);
const ViewParams = z
  .record(z.string().max(50), z.string().max(1000))
  .refine((p) => Object.keys(p).length <= 30, { message: "Zu viele Parameter" });

export const ViewInput = z.object({
  name: ViewName,
  parameter: ViewParams,
  fuerAlle: z.boolean().default(false),
});

export const ViewChange = z
  .object({ name: ViewName.optional(), parameter: ViewParams.optional(), fuerAlle: z.boolean().optional() })
  .refine((a) => a.name !== undefined || a.parameter !== undefined || a.fuerAlle !== undefined, {
    message: "Keine Änderung",
  });

export const ViewOrder = z.object({ ids: z.array(z.uuid()).min(1).max(200) });

type Row = typeof savedViewsTable.$inferSelect;
const toSavedView = (z: Row, user: AuthenticatedUser): SavedView => ({
  id: z.id,
  name: z.name,
  parameter: z.parameter as Record<string, string>,
  fuerAlle: z.fuerAlle,
  reihenfolge: z.reihenfolge,
  eigene: z.besitzer === user.id,
});

/** Ein Name ist je Zugang schon vergeben (eindeutiger Index ohne Groß- und Kleinschreibung) */
export const isNameTaken = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return (e?.code ?? e?.cause?.code) === "23505";
};

/** Was die Person sieht: ihre eigenen, und außer dem Prüfer die für alle freigegebenen */
const visibleTo = (user: AuthenticatedUser) =>
  user.role === "pruefer"
    ? eq(savedViewsTable.besitzer, user.id)
    : or(eq(savedViewsTable.besitzer, user.id), eq(savedViewsTable.fuerAlle, true));

export async function listViews(db: Database, user: AuthenticatedUser): Promise<SavedView[]> {
  const rows = await db
    .select()
    .from(savedViewsTable)
    .where(visibleTo(user))
    // Zuerst die für alle freigegebenen anderer, dann die eigenen, je in ihrer Reihenfolge
    .orderBy(
      sql`${savedViewsTable.besitzer} = ${user.id}`,
      asc(savedViewsTable.reihenfolge),
      sql`lower(${savedViewsTable.name})`,
    );
  return rows.map((z) => toSavedView(z, user));
}

/** Eine Ansicht, die die Person sieht, sonst null */
export async function loadView(db: Database, user: AuthenticatedUser, id: string): Promise<SavedView | null> {
  const [z] = await db
    .select()
    .from(savedViewsTable)
    .where(and(eq(savedViewsTable.id, id), visibleTo(user)));
  return z ? toSavedView(z, user) : null;
}

/** Legt eine Ansicht an, am Ende der eigenen Reihenfolge; die Parameter kommen in die feste Form */
export async function createView(
  db: Database,
  user: AuthenticatedUser,
  input: z.infer<typeof ViewInput>,
  actor: string,
): Promise<SavedView> {
  const [created] = await withActor(db, actor, async (tx) => {
    const [last] = await tx.execute<{ n: number | null }>(
      sql`select max(reihenfolge) as n from gespeicherte_ansichten where besitzer = ${user.id}`,
    );
    return tx
      .insert(savedViewsTable)
      .values({
        besitzer: user.id,
        name: input.name,
        parameter: normalizeParams(input.parameter),
        fuerAlle: input.fuerAlle,
        reihenfolge: (last?.n ?? -1) + 1,
      })
      .returning();
  });
  return toSavedView(created!, user);
}

/** Ändert eine eigene Ansicht; null, wenn es sie für die Person nicht als eigene gibt */
export async function updateView(
  db: Database,
  user: AuthenticatedUser,
  id: string,
  a: z.infer<typeof ViewChange>,
  actor: string,
): Promise<SavedView | null> {
  const [z] = await withActor(db, actor, (tx) =>
    tx
      .update(savedViewsTable)
      .set({
        ...(a.name !== undefined ? { name: a.name } : {}),
        ...(a.parameter !== undefined ? { parameter: normalizeParams(a.parameter) } : {}),
        ...(a.fuerAlle !== undefined ? { fuerAlle: a.fuerAlle } : {}),
        geaendertAm: new Date(),
      })
      .where(and(eq(savedViewsTable.id, id), eq(savedViewsTable.besitzer, user.id)))
      .returning(),
  );
  return z ? toSavedView(z, user) : null;
}

export async function deleteView(db: Database, user: AuthenticatedUser, id: string, actor: string) {
  const deleted = await withActor(db, actor, (tx) =>
    tx
      .delete(savedViewsTable)
      .where(and(eq(savedViewsTable.id, id), eq(savedViewsTable.besitzer, user.id)))
      .returning({ id: savedViewsTable.id }),
  );
  return deleted.length > 0;
}

/**
 * Setzt die Reihenfolge der eigenen Ansichten nach ids; fremde oder unbekannte IDs sind ein Fehler (false), dann
 * ändert sich nichts. Nur Zeilen, deren Platz sich ändert, kommen ins Audit-Log.
 */
export async function setViewOrder(db: Database, user: AuthenticatedUser, ids: string[], actor: string) {
  const unique = [...new Set(ids)];
  return withActor(db, actor, async (tx) => {
    const own = await tx
      .select({ id: savedViewsTable.id, reihenfolge: savedViewsTable.reihenfolge })
      .from(savedViewsTable)
      .where(and(eq(savedViewsTable.besitzer, user.id), inArray(savedViewsTable.id, unique)));
    if (own.length !== unique.length) return false;
    const previous = new Map(own.map((e) => [e.id, e.reihenfolge]));
    for (const [position, id] of unique.entries()) {
      if (previous.get(id) === position) continue;
      await tx
        .update(savedViewsTable)
        .set({ reihenfolge: position, geaendertAm: new Date() })
        .where(eq(savedViewsTable.id, id));
    }
    return true;
  });
}
