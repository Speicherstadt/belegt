import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isFuzzyShortEnough, isValidRegex } from "../../shared/matching.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumentKorrespondenten, korrespondenten, regeln, workflows } from "../db/schema.ts";
import type { Korrespondent } from "../einordnung/korrespondent-setzen.ts";
import type { Sicht } from "../zugang/sicht.ts";
import {
  changesMatching,
  conflictError,
  FUZZY_TEXT_TOO_LONG,
  filterToScope,
  MatchingInput,
  withinScopeSql,
  withUniqueConstraint,
} from "./catalog.ts";

export { korrespondentMitNamen, korrespondentSetzen } from "../einordnung/korrespondent-setzen.ts";

/*
 * Korrespondenten als Liste (docs/ordnung.md#korrespondenten): anlegen, umbenennen, zusammenführen, löschen. Die
 * Einordnung ist versiegelt und behält den Text, der beim Einordnen galt; umbenennen und zusammenführen ändern nur die
 * Liste und die Zuordnung in dokument_korrespondenten, jede Zeile im Audit-Log.
 */

const Name = z.string().trim().min(1).max(300);

const matchesRegexRequirements = (a: z.infer<typeof MatchingInput>) =>
  a.abgleich !== "regex" || (a.abgleichText !== undefined && isValidRegex(a.abgleichText.trim()));
const INVALID_REGEX = { message: "Kein gültiger regulärer Ausdruck", path: ["abgleichText"] };

export const CorrespondentInput = z
  .object({ name: Name, ...MatchingInput.shape })
  .refine(matchesRegexRequirements, INVALID_REGEX)
  .refine(isFuzzyShortEnough, FUZZY_TEXT_TOO_LONG);
export const CorrespondentChange = z
  .object({ name: Name.optional(), ...MatchingInput.shape })
  .refine((k) => k.name !== undefined || changesMatching(k), { message: "Name oder Zuordnung" })
  .refine(matchesRegexRequirements, INVALID_REGEX)
  .refine(isFuzzyShortEnough, FUZZY_TEXT_TOO_LONG);
export const MergeCorrespondentsInput = z.object({ ziel: z.uuid() });

export type { Korrespondent };

/**
 * Korrespondenten mit der Zahl ihrer Dokumente (ohne gelöschte); mit Zeitraum (Prüfer) nur die mit Dokumenten darin,
 * gezählt nur diese; mit Sichtbereich (Mitarbeiter) die seines Sichtbereichs (filterToScope)
 */
export async function listCorrespondents(
  db: Datenbank,
  scope?: Sicht,
): Promise<(Korrespondent & { anzahl: number })[]> {
  const rows = await db
    .select({
      k: korrespondenten,
      anzahl: sql<string>`(select count(*) from dokument_korrespondenten dk
                            where dk.korrespondent_id = "korrespondenten"."id"
                              and not exists (select 1 from loeschungen l
                                               where l.dokument_id = dk.dokument_id and l.bestaetigt_am is not null)
                              ${withinScopeSql("dk.dokument_id", scope)})`,
    })
    .from(korrespondenten)
    .orderBy(asc(sql`lower(${korrespondenten.name})`));
  const all = rows.map((z) => ({ ...z.k, anzahl: Number(z.anzahl) }));
  // Namen von Geschäftspartnern außerhalb seines Zeitraums sieht der Prüfer nicht
  return scope?.zeitraum ? all.filter((k) => k.anzahl > 0) : filterToScope(all, scope, "korrespondenten");
}

const normalizeMatchingText = <T extends { abgleichText?: string }>(e: T): T =>
  e.abgleichText === undefined ? e : { ...e, abgleichText: e.abgleichText.trim() };

export async function createCorrespondent(
  db: Datenbank,
  input: z.infer<typeof CorrespondentInput>,
  actor: string,
): Promise<Korrespondent> {
  const [created] = await withUniqueConstraint(
    mitAkteur(db, actor, (tx) => tx.insert(korrespondenten).values(normalizeMatchingText(input)).returning()),
  );
  return created!;
}

/** Umbenennen oder die Zuordnungsregel ändern; die versiegelten Einordnungen behalten ihren Text */
export async function updateCorrespondent(
  db: Datenbank,
  id: string,
  input: z.infer<typeof CorrespondentChange>,
  actor: string,
): Promise<Korrespondent | null> {
  const [k] = await withUniqueConstraint(
    mitAkteur(db, actor, (tx) =>
      tx.update(korrespondenten).set(normalizeMatchingText(input)).where(eq(korrespondenten.id, id)).returning(),
    ),
  );
  return k ?? null;
}

const isDeleted = sql`exists (select 1 from loeschungen l where l.dokument_id = ${dokumentKorrespondenten.dokumentId}
                               and l.bestaetigt_am is not null)`;

/**
 * Entfernt die Zuordnungen gelöschter Dokumente zu einem Korrespondenten (jede im Audit-Log, wie beim Löschen eines
 * Tags): Postgres lässt sie nicht mehr ändern, und ohne das ließe sich der Eintrag nie entfernen. Ihr Text bleibt in der
 * versiegelten Einordnung und im Audit-Log.
 */
const unlinkDeletedDocuments = (tx: Tx, id: string) =>
  tx.delete(dokumentKorrespondenten).where(sql`${dokumentKorrespondenten.korrespondentId} = ${id} and ${isDeleted}`);

/** Löscht einen Korrespondenten, den kein Dokument im Archiv nutzt; sonst ein Konflikt (zusammenführen) */
export function deleteCorrespondent(db: Datenbank, id: string, actor: string): Promise<boolean> {
  return mitAkteur(db, actor, async (tx) => {
    const [inUse] = await tx.execute<{ n: string }>(sql`
      select count(*) as n from dokument_korrespondenten
       where korrespondent_id = ${id} and not ${isDeleted}`);
    if (Number(inUse?.n ?? 0) > 0)
      throw conflictError(
        `Noch ${Number(inUse!.n) === 1 ? "1 Dokument hat" : `${inUse!.n} Dokumente haben`} diesen Korrespondenten; zusammenführen statt löschen`,
      );
    await unlinkDeletedDocuments(tx, id);
    await reassignRulesAndWorkflows(tx, id, null);
    return (
      (await tx.delete(korrespondenten).where(eq(korrespondenten.id, id)).returning({ id: korrespondenten.id }))
        .length > 0
    );
  });
}

/**
 * Führt zwei Schreibweisen zusammen: Die Dokumente von id bekommen ziel, Regeln und Workflows, die id vorschlagen oder
 * setzen, nennen danach ziel, und id verschwindet aus der Liste. Alles in einer Transaktion, jede Zeile im Audit-Log.
 */
export function mergeCorrespondents(
  db: Datenbank,
  id: string,
  targetId: string,
  actor: string,
): Promise<Korrespondent | null> {
  if (id === targetId)
    return Promise.reject(conflictError("Ein Korrespondent lässt sich nicht mit sich selbst zusammenführen"));
  return mitAkteur(db, actor, async (tx) => {
    const existing = await tx
      .select()
      .from(korrespondenten)
      .where(sql`${korrespondenten.id} in (${id}, ${targetId})`)
      .for("update");
    const target = existing.find((k) => k.id === targetId);
    if (existing.length !== 2 || !target) return null;
    await unlinkDeletedDocuments(tx, id);
    await tx
      .update(dokumentKorrespondenten)
      .set({ korrespondentId: targetId, geaendertAm: sql`now()` })
      .where(eq(dokumentKorrespondenten.korrespondentId, id));
    await reassignRulesAndWorkflows(tx, id, targetId);
    await reassignScopes(tx, id, targetId);
    await tx.delete(korrespondenten).where(eq(korrespondenten.id, id));
    return target;
  });
}

/**
 * Sichtbereiche von Mitarbeitern und offenen Einladungen, die den Korrespondenten erlauben, erlauben danach ziel
 * (server/zugang/sicht.ts). Beim Löschen bleibt die ID stehen: Eine leere Liste schränkte nicht mehr ein.
 */
async function reassignScopes(tx: Tx, id: string, targetId: string) {
  const updatedScope = sql`jsonb_set(sichtbereich, '{korrespondenten}', (
    select coalesce(jsonb_agg(distinct case when k = ${id} then ${targetId} else k end), '[]'::jsonb)
      from jsonb_array_elements_text(sichtbereich -> 'korrespondenten') k))`;
  const referencesCorrespondent = sql`jsonb_typeof(sichtbereich -> 'korrespondenten') = 'array'
    and sichtbereich -> 'korrespondenten' ? ${id}`;
  await tx.execute(sql`update "user" set sichtbereich = ${updatedScope} where ${referencesCorrespondent}`);
  await tx.execute(
    sql`update einladungen set sichtbereich = ${updatedScope} where eingeloest_am is null and ${referencesCorrespondent}`,
  );
}

/** Regeln und Workflows, die den Korrespondenten nennen, auf ziel umstellen; ohne ziel fällt er dort weg */
async function reassignRulesAndWorkflows(tx: Tx, id: string, targetId: string | null) {
  const all = await tx.select({ id: regeln.id, ordnung: regeln.ordnung }).from(regeln);
  for (const r of all) {
    const o = r.ordnung as { korrespondent?: string | null } | null;
    if (o?.korrespondent === id)
      await tx
        .update(regeln)
        .set({ ordnung: { ...o, korrespondent: targetId } })
        .where(eq(regeln.id, r.id));
  }
  const flows = await tx
    .select({ id: workflows.id, bedingungen: workflows.bedingungen, aktionen: workflows.aktionen })
    .from(workflows);
  for (const w of flows) {
    const b = w.bedingungen as { korrespondent?: string };
    const actions = w.aktionen as { art: string; korrespondent?: string }[];
    const updatedConditions =
      b.korrespondent === id
        ? targetId
          ? { ...b, korrespondent: targetId }
          : Object.fromEntries(Object.entries(b).filter(([k]) => k !== "korrespondent"))
        : b;
    const updatedActions = actions.map((a) =>
      a.art === "korrespondent" && a.korrespondent === id ? { ...a, korrespondent: targetId } : a,
    );
    if (updatedConditions !== b || updatedActions.some((a, i) => a !== actions[i]))
      await tx
        .update(workflows)
        .set({ bedingungen: updatedConditions, aktionen: updatedActions })
        .where(eq(workflows.id, w.id));
  }
}
