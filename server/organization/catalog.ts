import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  isFuzzyShortEnough,
  isValidRegex,
  MATCH_ALGORITHMS,
  MAX_FUZZY_TEXT,
  MAX_MATCHING_TEXT,
} from "../../shared/matching.ts";
import {
  COLOR_NAMES,
  type Color,
  FIELD_TYPES,
  type FieldType,
  parseAmount,
  VALUE_LIMIT,
} from "../../shared/organization.ts";
import { RETENTION_KINDS } from "../../shared/retention.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumentDokumenttypen, dokumentTags, dokumenttypen, felder, feldwerte, tags } from "../db/schema.ts";
import { type Sicht, sichtBedingung } from "../zugang/sicht.ts";

/*
 * Tags, Dokumenttypen und eigene Felder anlegen, ändern und löschen. Löschen entfernt erst die Zuordnungen, Zeile für
 * Zeile, damit jede im Audit-Log steht, dann die Definition. Die Zuordnung zu Dokumenten steht in server/ordnung/zuordnung.ts.
 */

const Name = z.string().trim().min(1).max(100);

/**
 * Zuordnungsregel (shared/matching.ts); ein regulärer Ausdruck kommt mit seinem Text und muss sich übersetzen lassen
 */
export const MatchingInput = z.object({
  abgleich: z.enum(MATCH_ALGORITHMS).optional(),
  abgleichText: z.string().max(MAX_MATCHING_TEXT).optional(),
  grossKleinEgal: z.boolean().optional(),
});
const isMatchingInputValid = (a: z.infer<typeof MatchingInput>) =>
  a.abgleich !== "regex" || (a.abgleichText !== undefined && isValidRegex(a.abgleichText.trim()));
const INVALID_REGEX = { message: "Kein gültiger regulärer Ausdruck", path: ["abgleichText"] };
export const FUZZY_TEXT_TOO_LONG = {
  message: `Für „unscharf“ höchstens ${MAX_FUZZY_TEXT} Zeichen`,
  path: ["abgleichText"],
};
/** Ob eine Änderung etwas an der Zuordnungsregel ändert */
export const changesMatching = (a: z.infer<typeof MatchingInput>) =>
  a.abgleich !== undefined || a.abgleichText !== undefined || a.grossKleinEgal !== undefined;

export const TagInput = z
  .object({ name: Name, farbe: z.enum(COLOR_NAMES as [Color, ...Color[]]).default("grau"), ...MatchingInput.shape })
  .refine(isMatchingInputValid, INVALID_REGEX)
  .refine(isFuzzyShortEnough, FUZZY_TEXT_TOO_LONG);
export const TagChange = z
  .object({
    name: Name.optional(),
    farbe: z.enum(COLOR_NAMES as [Color, ...Color[]]).optional(),
    ...MatchingInput.shape,
  })
  .refine((t) => t.name !== undefined || t.farbe !== undefined || changesMatching(t), {
    message: "Name, Farbe oder Zuordnung",
  })
  .refine(isMatchingInputValid, INVALID_REGEX)
  .refine(isFuzzyShortEnough, FUZZY_TEXT_TOO_LONG);

export const DocumentTypeInput = z
  .object({ name: Name, vorgabeArt: z.enum(RETENTION_KINDS).nullable().default(null), ...MatchingInput.shape })
  .refine(isMatchingInputValid, INVALID_REGEX)
  .refine(isFuzzyShortEnough, FUZZY_TEXT_TOO_LONG);
export const DocumentTypeChange = z
  .object({ name: Name.optional(), vorgabeArt: z.enum(RETENTION_KINDS).nullable().optional(), ...MatchingInput.shape })
  .refine((t) => t.name !== undefined || t.vorgabeArt !== undefined || changesMatching(t), {
    message: "Name, Vorgabe-Art oder Zuordnung",
  })
  .refine(isMatchingInputValid, INVALID_REGEX)
  .refine(isFuzzyShortEnough, FUZZY_TEXT_TOO_LONG);

const Options = z
  .array(z.string().trim().min(1).max(100))
  .max(50)
  .refine((o) => new Set(o.map((x) => x.toLowerCase())).size === o.length, { message: "Optionen doppelt" });

export const FieldInput = z
  .object({ name: Name, typ: z.enum(FIELD_TYPES), optionen: Options.default([]) })
  .refine((f) => (f.typ === "auswahl") === f.optionen.length > 0, {
    message: "Optionen gibt es genau bei auswahl, dort mindestens eine",
  });
export const FieldChange = z
  .object({ name: Name.optional(), optionen: Options.min(1).optional() })
  .refine((f) => f.name !== undefined || f.optionen !== undefined, { message: "Name oder Optionen" });

export type Tag = typeof tags.$inferSelect;
export type DocumentType = typeof dokumenttypen.$inferSelect;
export type Field = Omit<typeof felder.$inferSelect, "typ"> & { typ: FieldType };

/** Fehler, den die Oberfläche verständlich zeigen kann (409); keine Klasse, nur ein Error mit Kennung */
export const conflictError = (message: string) => Object.assign(new Error(message), { konflikt: true as const });
export const isConflictError = (err: unknown): err is Error & { konflikt: true } =>
  err instanceof Error && "konflikt" in err;

/** Doppelter Name (eindeutiger Index ohne Groß- und Kleinschreibung) als verständlicher Konflikt */
export async function withUniqueConstraint<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === "23505") throw conflictError("Den Namen gibt es schon");
    throw err;
  }
}

/**
 * Nur Dokumente zählen, die der Zugang sieht (server/zugang/sicht.ts). Die Spalte der äußeren Tabelle ist
 * ausgeschrieben: Drizzle ließe den Tabellennamen weg, und "id" träfe dann die innere Tabelle
 */
export const withinScopeSql = (column: string, scope?: Sicht) =>
  scope ? sql` and ${sichtBedingung(column, scope)}` : sql``;

/**
 * Was ein Mitarbeiter von einer Liste sieht: hat sein Sichtbereich für diese Art Einträge, nur diese, sonst alle außer
 * den ausgeschlossenen Tags. Gezählt werden in jedem Fall nur Dokumente in seiner Sicht.
 */
export function filterToScope<T extends { id: string }>(
  list: T[],
  scope: Sicht | undefined,
  art: "tags" | "dokumenttypen" | "korrespondenten",
): T[] {
  const b = scope?.bereich;
  if (!b) return list;
  const allowed = b[art];
  return list.filter((e) => (allowed.length ? allowed.includes(e.id) : art !== "tags" || !b.ohneTags.includes(e.id)));
}

type Identified = { id: string };

/**
 * Ein Vorschlag (Regel, Zuordnungsregel, gelernt, Sprachmodell) für einen Mitarbeiter: nur Tags, Dokumenttyp und
 * Korrespondent, die er auch in den Listen sieht (filterToScope); ohne Sichtbereich unverändert
 */
export function restrictSuggestionToScope<
  V extends { tags: Identified[]; dokumenttyp: Identified | null; korrespondent: Identified | null },
>(v: V, scope: Sicht | undefined): V {
  if (!scope?.bereich) return v;
  const restrictItem = <T extends Identified>(x: T | null, art: "dokumenttypen" | "korrespondenten") =>
    x ? (filterToScope([x], scope, art)[0] ?? null) : null;
  return {
    ...v,
    tags: filterToScope(v.tags, scope, "tags"),
    dokumenttyp: restrictItem(v.dokumenttyp, "dokumenttypen"),
    korrespondent: restrictItem(v.korrespondent, "korrespondenten"),
  };
}

/** Tags mit der Zahl ihrer Dokumente; mit Sicht (Prüfer, Mitarbeiter) nur der Dokumente darin */
export async function listTags(db: Datenbank, scope?: Sicht): Promise<(Tag & { anzahl: number })[]> {
  const rows = await db
    .select({
      tag: tags,
      anzahl: sql<string>`(select count(*) from dokument_tags dt
                            where dt.tag_id = "tags"."id"${withinScopeSql("dt.dokument_id", scope)})`,
    })
    .from(tags)
    .orderBy(asc(sql`lower(${tags.name})`));
  return filterToScope(
    rows.map((z) => ({ ...z.tag, anzahl: Number(z.anzahl) })),
    scope,
    "tags",
  );
}

export async function createTag(db: Datenbank, input: z.infer<typeof TagInput>, actor: string): Promise<Tag> {
  const [created] = await withUniqueConstraint(mitAkteur(db, actor, (tx) => tx.insert(tags).values(input).returning()));
  return created!;
}

export async function updateTag(
  db: Datenbank,
  id: string,
  input: z.infer<typeof TagChange>,
  actor: string,
): Promise<Tag | null> {
  const [t] = await withUniqueConstraint(
    mitAkteur(db, actor, (tx) => tx.update(tags).set(input).where(eq(tags.id, id)).returning()),
  );
  return t ?? null;
}

/** Löscht einen Tag: erst seine Zuordnungen (jede im Audit-Log), dann den Tag; die Dokumente bleiben unberührt */
export function deleteTag(db: Datenbank, id: string, actor: string): Promise<boolean> {
  return mitAkteur(db, actor, async (tx) => {
    await tx.delete(dokumentTags).where(eq(dokumentTags.tagId, id));
    return (await tx.delete(tags).where(eq(tags.id, id)).returning({ id: tags.id })).length > 0;
  });
}

/** Den Tag mit diesem Namen (ohne Groß- und Kleinschreibung), angelegt, falls es ihn nicht gibt; gekürzt auf 100 Zeichen */
export async function tagByName(tx: Tx, name: string): Promise<Tag> {
  const normalized = Name.parse(name.trim().slice(0, 100));
  await tx.execute(sql`insert into tags (name) values (${normalized}) on conflict ((lower(name))) do nothing`);
  const [t] = await tx.select().from(tags).where(sql`lower(${tags.name}) = lower(${normalized})`);
  return t!;
}

/** Der Dokumenttyp mit diesem Namen (ohne Groß- und Kleinschreibung), angelegt, falls es ihn nicht gibt; gekürzt auf 100 Zeichen */
export async function documentTypeByName(tx: Tx, name: string): Promise<DocumentType> {
  const normalized = Name.parse(name.trim().slice(0, 100));
  await tx.execute(sql`insert into dokumenttypen (name) values (${normalized}) on conflict ((lower(name))) do nothing`);
  const [t] = await tx.select().from(dokumenttypen).where(sql`lower(${dokumenttypen.name}) = lower(${normalized})`);
  return t!;
}

/** Dokumenttypen mit der Zahl ihrer Dokumente; mit Sicht (Prüfer, Mitarbeiter) nur der Dokumente darin */
export async function listDocumentTypes(db: Datenbank, scope?: Sicht): Promise<(DocumentType & { anzahl: number })[]> {
  const rows = await db
    .select({
      typ: dokumenttypen,
      anzahl: sql<string>`(select count(*) from dokument_dokumenttypen dd
                            where dd.dokumenttyp_id = "dokumenttypen"."id"${withinScopeSql("dd.dokument_id", scope)})`,
    })
    .from(dokumenttypen)
    .orderBy(asc(sql`lower(${dokumenttypen.name})`));
  return filterToScope(
    rows.map((z) => ({ ...z.typ, anzahl: Number(z.anzahl) })),
    scope,
    "dokumenttypen",
  );
}

export async function createDocumentType(
  db: Datenbank,
  input: z.infer<typeof DocumentTypeInput>,
  actor: string,
): Promise<DocumentType> {
  const [created] = await withUniqueConstraint(
    mitAkteur(db, actor, (tx) => tx.insert(dokumenttypen).values(input).returning()),
  );
  return created!;
}

export async function updateDocumentType(
  db: Datenbank,
  id: string,
  input: z.infer<typeof DocumentTypeChange>,
  actor: string,
): Promise<DocumentType | null> {
  const [t] = await withUniqueConstraint(
    mitAkteur(db, actor, (tx) => tx.update(dokumenttypen).set(input).where(eq(dokumenttypen.id, id)).returning()),
  );
  return t ?? null;
}

export function deleteDocumentType(db: Datenbank, id: string, actor: string): Promise<boolean> {
  return mitAkteur(db, actor, async (tx) => {
    await tx.delete(dokumentDokumenttypen).where(eq(dokumentDokumenttypen.dokumenttypId, id));
    return (
      (await tx.delete(dokumenttypen).where(eq(dokumenttypen.id, id)).returning({ id: dokumenttypen.id })).length > 0
    );
  });
}

export async function listFields(db: Datenbank | Tx): Promise<Field[]> {
  return (await db
    .select()
    .from(felder)
    .orderBy(asc(sql`lower(${felder.name})`))) as Field[];
}

export async function createField(db: Datenbank, input: z.infer<typeof FieldInput>, actor: string): Promise<Field> {
  const [created] = await withUniqueConstraint(
    mitAkteur(db, actor, (tx) => tx.insert(felder).values(input).returning()),
  );
  return created as Field;
}

/** Ändert Name oder Optionen; eine Option, die ein Dokument noch nutzt, lässt sich nicht entfernen */
export async function updateField(
  db: Datenbank,
  id: string,
  input: z.infer<typeof FieldChange>,
  actor: string,
): Promise<Field | null> {
  return withUniqueConstraint(
    mitAkteur(db, actor, async (tx) => {
      const [field] = await tx.select().from(felder).where(eq(felder.id, id)).for("update");
      if (!field) return null;
      if (input.optionen) {
        if (field.typ !== "auswahl") throw conflictError("Optionen gibt es nur bei einem Auswahlfeld");
        const inUse = await tx
          .selectDistinct({ wert: feldwerte.wertText })
          .from(feldwerte)
          .where(eq(feldwerte.feldId, id));
        const missing = inUse.map((g) => g.wert).filter((w) => w !== null && !input.optionen!.includes(w));
        if (missing.length) throw conflictError(`Noch genutzt: ${missing.join(", ")}`);
      }
      const [created] = await tx.update(felder).set(input).where(eq(felder.id, id)).returning();
      return created as Field;
    }),
  );
}

export function deleteField(db: Datenbank, id: string, actor: string): Promise<boolean> {
  return mitAkteur(db, actor, async (tx) => {
    await tx.delete(feldwerte).where(eq(feldwerte.feldId, id));
    return (await tx.delete(felder).where(eq(felder.id, id)).returning({ id: felder.id })).length > 0;
  });
}

/** Spalten eines Feldwerts in feldwerte; genau eine ist gesetzt */
export interface FieldValueColumns {
  wertText: string | null;
  wertZahl: number | null;
  wertDatum: string | null;
  wertBool: boolean | null;
}

const emptyColumns: FieldValueColumns = { wertText: null, wertZahl: null, wertDatum: null, wertBool: null };

const Integer = z.number().int().min(-VALUE_LIMIT).max(VALUE_LIMIT);
const isRealDate = (t: string) => {
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
};
export const DateInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealDate, { message: "Kein gültiger Tag" });

/** Betrag als ganze Cent oder als Text in deutscher Schreibweise („1.234,56“) */
export const AmountInput = z.union([
  Integer,
  z.string().transform((t, ctx) => {
    const cents = parseAmount(t);
    if (cents === null) {
      ctx.addIssue({ code: "custom", message: "Kein Betrag, erwartet etwa 1.234,56" });
      return z.NEVER;
    }
    return cents;
  }),
]);

/** Prüft einen Wert gegen den Typ seines Feldes (Zod) und gibt die Spalten zurück, in die er gehört */
export function encodeFieldValue(field: Pick<Field, "typ" | "optionen">, value: unknown): FieldValueColumns {
  switch (field.typ) {
    case "text":
      return { ...emptyColumns, wertText: z.string().trim().min(1).max(1000).parse(value) };
    case "auswahl":
      return { ...emptyColumns, wertText: z.enum(field.optionen as [string, ...string[]]).parse(value) };
    case "link":
      return {
        ...emptyColumns,
        // Nur http und https: ein javascript:-Link wäre beim Klick ein Skript
        wertText: z
          .url({ protocol: /^https?$/ })
          .max(2000)
          .parse(typeof value === "string" ? value.trim() : value),
      };
    case "zahl":
      return { ...emptyColumns, wertZahl: Integer.parse(value) };
    case "betrag":
      return { ...emptyColumns, wertZahl: AmountInput.parse(value) };
    case "datum":
      return { ...emptyColumns, wertDatum: DateInput.parse(value) };
    case "ja_nein":
      return { ...emptyColumns, wertBool: z.boolean().parse(value) };
  }
}

/** Der Wert aus den Spalten, wie ihn die Schnittstelle liefert */
export function decodeFieldValue(s: FieldValueColumns): string | number | boolean | null {
  return s.wertText ?? s.wertZahl ?? s.wertDatum ?? s.wertBool;
}
