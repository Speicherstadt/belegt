import { inArray } from "drizzle-orm";
import { z } from "zod";
import type { ResolvedSuggestion } from "../../shared/api/organization.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumenttypen, korrespondenten, tags } from "../db/schema.ts";
import { felderListen, feldwertAus, feldwertSpalten, konflikt } from "../ordnung/ordnung.ts";

/*
 * Vorschläge für Tags, Dokumenttyp, Korrespondent und Feldwerte, wie sie eine Regel speichert. Ein Vorschlag ist nur ein Vorschlag:
 * Gesetzt wird er erst, wenn ein Mensch ihn übernimmt. Was seit dem Anlegen der Regel gelöscht wurde, fällt weg.
 */

const Id = z.uuid();

export const OrganizationSuggestionInput = z.object({
  tags: z.array(Id).max(20).default([]),
  dokumenttyp: Id.nullable().default(null),
  korrespondent: Id.nullable().default(null),
  felder: z
    .array(z.object({ feldId: Id, wert: z.unknown() }))
    .max(20)
    .default([]),
});
export type OrganizationSuggestionInput = z.infer<typeof OrganizationSuggestionInput>;

/** Prüft einen Vorschlag beim Anlegen einer Regel und gibt ihn mit gespeicherten Werten zurück (Betrag in Cent) */
export async function validateOrganizationSuggestion(
  db: Datenbank,
  o: OrganizationSuggestionInput,
): Promise<OrganizationSuggestionInput> {
  if (o.tags.length) {
    const existing = await db.select({ id: tags.id }).from(tags).where(inArray(tags.id, o.tags));
    if (existing.length !== new Set(o.tags).size) throw konflikt("Unbekannter Tag");
  }
  if (o.dokumenttyp) {
    const existing = await db
      .select({ id: dokumenttypen.id })
      .from(dokumenttypen)
      .where(inArray(dokumenttypen.id, [o.dokumenttyp]));
    if (!existing.length) throw konflikt("Unbekannter Dokumenttyp");
  }
  if (o.korrespondent) {
    const existing = await db
      .select({ id: korrespondenten.id })
      .from(korrespondenten)
      .where(inArray(korrespondenten.id, [o.korrespondent]));
    if (!existing.length) throw konflikt("Unbekannter Korrespondent");
  }
  const fieldsById = new Map((await felderListen(db)).map((f) => [f.id, f]));
  return {
    tags: [...new Set(o.tags)],
    dokumenttyp: o.dokumenttyp,
    korrespondent: o.korrespondent,
    felder: o.felder.map(({ feldId, wert: value }) => {
      const field = fieldsById.get(feldId);
      if (!field) throw konflikt("Unbekanntes Feld");
      try {
        return { feldId, wert: feldwertAus(feldwertSpalten(field, value)) };
      } catch {
        throw Object.assign(konflikt(`Ungültiger Wert für „${field.name}“`), { ungueltig: true });
      }
    }),
  };
}

/** Der Vorschlag mit Namen; Gelöschtes und Werte, die nicht mehr passen (etwa eine entfernte Option), fallen weg */
export async function resolveOrganizationSuggestion(db: Datenbank, raw: unknown): Promise<ResolvedSuggestion | null> {
  const o = OrganizationSuggestionInput.safeParse(raw ?? {});
  if (!o.success) return null;
  const { tags: tagIds, dokumenttyp, korrespondent, felder } = o.data;
  const [t, documentType, correspondent, fields] = await Promise.all([
    tagIds.length
      ? db.select({ id: tags.id, name: tags.name, farbe: tags.farbe }).from(tags).where(inArray(tags.id, tagIds))
      : [],
    dokumenttyp
      ? db
          .select({ id: dokumenttypen.id, name: dokumenttypen.name })
          .from(dokumenttypen)
          .where(inArray(dokumenttypen.id, [dokumenttyp]))
      : [],
    korrespondent
      ? db
          .select({ id: korrespondenten.id, name: korrespondenten.name })
          .from(korrespondenten)
          .where(inArray(korrespondenten.id, [korrespondent]))
      : [],
    felder.length ? felderListen(db) : [],
  ]);
  const fieldsById = new Map(fields.map((f) => [f.id, f]));
  const resolved: ResolvedSuggestion = {
    tags: t,
    dokumenttyp: documentType[0] ?? null,
    korrespondent: correspondent[0] ?? null,
    felder: felder.flatMap(({ feldId, wert: value }) => {
      const field = fieldsById.get(feldId);
      if (!field) return [];
      try {
        const w = feldwertAus(feldwertSpalten(field, value));
        return w === null ? [] : [{ feldId, name: field.name, typ: field.typ, wert: w }];
      } catch {
        return [];
      }
    }),
  };
  return resolved.tags.length || resolved.dokumenttyp || resolved.korrespondent || resolved.felder.length
    ? resolved
    : null;
}
