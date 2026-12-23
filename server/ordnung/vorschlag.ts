import { inArray } from "drizzle-orm";
import { z } from "zod";
import type { ResolvedSuggestion } from "../../shared/api/organization.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumenttypen, korrespondenten, tags } from "../db/schema.ts";
import { conflictError, decodeFieldValue, encodeFieldValue, listFields } from "../organization/catalog.ts";

/*
 * Vorschläge für Tags, Dokumenttyp, Korrespondent und Feldwerte, wie sie eine Regel speichert. Ein Vorschlag ist nur ein Vorschlag:
 * Gesetzt wird er erst, wenn ein Mensch ihn übernimmt. Was seit dem Anlegen der Regel gelöscht wurde, fällt weg.
 */

const Id = z.uuid();

export const OrdnungsVorschlag = z.object({
  tags: z.array(Id).max(20).default([]),
  dokumenttyp: Id.nullable().default(null),
  korrespondent: Id.nullable().default(null),
  felder: z
    .array(z.object({ feldId: Id, wert: z.unknown() }))
    .max(20)
    .default([]),
});
export type OrdnungsVorschlag = z.infer<typeof OrdnungsVorschlag>;

export type AufgeloesterVorschlag = ResolvedSuggestion;

/** Prüft einen Vorschlag beim Anlegen einer Regel und gibt ihn mit gespeicherten Werten zurück (Betrag in Cent) */
export async function vorschlagPruefen(db: Datenbank, o: OrdnungsVorschlag): Promise<OrdnungsVorschlag> {
  if (o.tags.length) {
    const da = await db.select({ id: tags.id }).from(tags).where(inArray(tags.id, o.tags));
    if (da.length !== new Set(o.tags).size) throw conflictError("Unbekannter Tag");
  }
  if (o.dokumenttyp) {
    const da = await db
      .select({ id: dokumenttypen.id })
      .from(dokumenttypen)
      .where(inArray(dokumenttypen.id, [o.dokumenttyp]));
    if (!da.length) throw conflictError("Unbekannter Dokumenttyp");
  }
  if (o.korrespondent) {
    const da = await db
      .select({ id: korrespondenten.id })
      .from(korrespondenten)
      .where(inArray(korrespondenten.id, [o.korrespondent]));
    if (!da.length) throw conflictError("Unbekannter Korrespondent");
  }
  const jeId = new Map((await listFields(db)).map((f) => [f.id, f]));
  return {
    tags: [...new Set(o.tags)],
    dokumenttyp: o.dokumenttyp,
    korrespondent: o.korrespondent,
    felder: o.felder.map(({ feldId, wert }) => {
      const feld = jeId.get(feldId);
      if (!feld) throw conflictError("Unbekanntes Feld");
      try {
        return { feldId, wert: decodeFieldValue(encodeFieldValue(feld, wert)) };
      } catch {
        throw Object.assign(conflictError(`Ungültiger Wert für „${feld.name}“`), { ungueltig: true });
      }
    }),
  };
}

/** Der Vorschlag mit Namen; Gelöschtes und Werte, die nicht mehr passen (etwa eine entfernte Option), fallen weg */
export async function vorschlagAufloesen(db: Datenbank, roh: unknown): Promise<AufgeloesterVorschlag | null> {
  const o = OrdnungsVorschlag.safeParse(roh ?? {});
  if (!o.success) return null;
  const { tags: tagIds, dokumenttyp, korrespondent, felder } = o.data;
  const [t, typ, korr, alleFelder] = await Promise.all([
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
    felder.length ? listFields(db) : [],
  ]);
  const jeId = new Map(alleFelder.map((f) => [f.id, f]));
  const aufgeloest: AufgeloesterVorschlag = {
    tags: t,
    dokumenttyp: typ[0] ?? null,
    korrespondent: korr[0] ?? null,
    felder: felder.flatMap(({ feldId, wert }) => {
      const feld = jeId.get(feldId);
      if (!feld) return [];
      try {
        const w = decodeFieldValue(encodeFieldValue(feld, wert));
        return w === null ? [] : [{ feldId, name: feld.name, typ: feld.typ, wert: w }];
      } catch {
        return [];
      }
    }),
  };
  return aufgeloest.tags.length || aufgeloest.dokumenttyp || aufgeloest.korrespondent || aufgeloest.felder.length
    ? aufgeloest
    : null;
}
