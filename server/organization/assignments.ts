import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { BulkResult, Organization } from "../../shared/api/organization.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import {
  dokumentDokumenttypen,
  dokumente,
  dokumentKorrespondenten,
  dokumentTags,
  dokumenttypen,
  feldwerte,
  korrespondenten,
  tags,
} from "../db/schema.ts";
import { aktuelle, EinordnungEingabe, einordnenIn } from "../einordnung/einordnung.ts";
import { korrespondentSetzen } from "../einordnung/korrespondent-setzen.ts";
import { type Feld, felderListen, feldwertAus, feldwertSpalten, konflikt } from "../ordnung/ordnung.ts";
import { imSichtbereichBleiben, type Sicht } from "../zugang/sicht.ts";

/*
 * Tags, Dokumenttyp, Korrespondent und Feldwerte an Dokumenten, einzeln und als Sammelbearbeitung. Alles in einer Transaktion mit
 * Akteur; jede Zeile steht im Audit-Log. Die Sammelbearbeitung kann auch einordnen, mit denselben Regeln wie die
 * Einordnung eines einzelnen Dokuments (Trigger in Postgres: nicht nach der Löschung).
 */

const Id = z.uuid();

/** Einordnung in der Sammelbearbeitung: entstanden „eingang“ nimmt den Tag des Eingangs jedes Dokuments */
const BulkClassificationInput = EinordnungEingabe.extend({
  entstanden: z.union([EinordnungEingabe.shape.entstanden, z.literal("eingang")]),
  /** Nur Dokumente im Eingang; schon eingeordnete werden übersprungen. false ordnet alle neu ein (neue Version) */
  nurOffene: z.boolean().default(true),
});

export const OrganizationChangeInput = z
  .object({
    tagsHinzu: z.array(Id).max(50).default([]),
    tagsWeg: z.array(Id).max(50).default([]),
    /** undefined lässt den Typ, null entfernt ihn */
    dokumenttyp: Id.nullable().optional(),
    /** Korrespondent aus der Liste; undefined lässt ihn, null entfernt ihn */
    korrespondent: Id.nullable().optional(),
    /** wert null entfernt den Wert */
    felder: z
      .array(z.object({ feldId: Id, wert: z.unknown() }))
      .max(50)
      .default([]),
    einordnung: BulkClassificationInput.optional(),
  })
  .refine(
    (a) =>
      a.tagsHinzu.length + a.tagsWeg.length + a.felder.length > 0 ||
      a.dokumenttyp !== undefined ||
      a.korrespondent !== undefined ||
      a.einordnung !== undefined,
    { message: "Keine Änderung" },
  );
export type OrganizationChangeInput = z.infer<typeof OrganizationChangeInput>;

export const BulkOrganizationInput = z.intersection(
  z.object({ ids: z.array(Id).min(1).max(500) }),
  OrganizationChangeInput,
);

/** Tags, Dokumenttyp, Korrespondent und Feldwerte eines Dokuments */
export async function organizationForDocument(db: Datenbank, documentId: string): Promise<Organization> {
  const [t, documentType, correspondents, values, fields] = await Promise.all([
    db
      .select({ id: tags.id, name: tags.name, farbe: tags.farbe })
      .from(dokumentTags)
      .innerJoin(tags, eq(tags.id, dokumentTags.tagId))
      .where(eq(dokumentTags.dokumentId, documentId))
      .orderBy(sql`lower(${tags.name})`),
    db
      .select({ id: dokumenttypen.id, name: dokumenttypen.name, vorgabeArt: dokumenttypen.vorgabeArt })
      .from(dokumentDokumenttypen)
      .innerJoin(dokumenttypen, eq(dokumenttypen.id, dokumentDokumenttypen.dokumenttypId))
      .where(eq(dokumentDokumenttypen.dokumentId, documentId)),
    db
      .select({ id: korrespondenten.id, name: korrespondenten.name })
      .from(dokumentKorrespondenten)
      .innerJoin(korrespondenten, eq(korrespondenten.id, dokumentKorrespondenten.korrespondentId))
      .where(eq(dokumentKorrespondenten.dokumentId, documentId)),
    db.select().from(feldwerte).where(eq(feldwerte.dokumentId, documentId)),
    felderListen(db),
  ]);
  const valuesByField = new Map(values.map((w) => [w.feldId, w]));
  return {
    tags: t,
    dokumenttyp: documentType[0] ?? null,
    korrespondent: correspondents[0] ?? null,
    felder: fields.flatMap((f) => {
      const w = valuesByField.get(f.id);
      const value = w ? feldwertAus(w) : null;
      return value === null ? [] : [{ feldId: f.id, name: f.name, typ: f.typ, wert: value }];
    }),
  };
}

/** Prüft eine Änderung vorab: Tags, Typ und Felder gibt es, jeder Wert passt zu seinem Feld */
async function prepareChange(tx: Tx, a: OrganizationChangeInput) {
  const ids = [...new Set([...a.tagsHinzu, ...a.tagsWeg])];
  if (ids.length) {
    const existing = await tx.select({ id: tags.id }).from(tags).where(inArray(tags.id, ids));
    if (existing.length !== ids.length) throw konflikt("Unbekannter Tag");
  }
  if (a.dokumenttyp) {
    const [documentType] = await tx
      .select({ id: dokumenttypen.id })
      .from(dokumenttypen)
      .where(eq(dokumenttypen.id, a.dokumenttyp));
    if (!documentType) throw konflikt("Unbekannter Dokumenttyp");
  }
  if (a.korrespondent) {
    const [k] = await tx
      .select({ id: korrespondenten.id })
      .from(korrespondenten)
      .where(eq(korrespondenten.id, a.korrespondent));
    if (!k) throw konflikt("Unbekannter Korrespondent");
  }
  const fieldsById = new Map<string, Feld>((await felderListen(tx)).map((f) => [f.id, f]));
  return a.felder.map(({ feldId, wert: value }) => {
    const field = fieldsById.get(feldId);
    if (!field) throw konflikt("Unbekanntes Feld");
    if (value === null || value === undefined || value === "") return { feldId, spalten: null };
    const validated = (() => {
      try {
        return feldwertSpalten(field, value);
      } catch {
        throw Object.assign(konflikt(`Ungültiger Wert für „${field.name}“`), { ungueltig: true });
      }
    })();
    return { feldId, spalten: validated };
  });
}

/** Fehler eines Dokuments als Text: Meldungen der Trigger (check_violation) und von retentionEnd, nie SQL */
function errorMessage(err: unknown): string {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const errorSource = e?.code ? e : e?.cause;
  if (errorSource?.code === "23514") return errorSource.message ?? "Nicht erlaubt";
  if (err instanceof Error && !("code" in err) && !("cause" in err && err.cause)) return err.message;
  return "Nicht möglich";
}

async function documentReceivedDate(tx: Tx, id: string): Promise<string | null> {
  const [d] = await tx.execute<{ tag: string }>(
    sql`select (eingegangen_am at time zone 'Europe/Berlin')::date::text as tag from dokumente where id = ${id}`,
  );
  return d?.tag ?? null;
}

/** Wendet eine geprüfte Änderung auf ein Dokument an */
async function applyChange(
  tx: Tx,
  id: string,
  a: OrganizationChangeInput,
  values: Awaited<ReturnType<typeof prepareChange>>,
  scope?: Sicht,
): Promise<{ eingeordnet: boolean }> {
  const receivedDate = await documentReceivedDate(tx, id);
  if (!receivedDate) throw new Error("Nicht gefunden");
  if (a.tagsWeg.length)
    await tx.delete(dokumentTags).where(and(eq(dokumentTags.dokumentId, id), inArray(dokumentTags.tagId, a.tagsWeg)));
  for (const tagId of a.tagsHinzu)
    await tx.insert(dokumentTags).values({ dokumentId: id, tagId }).onConflictDoNothing();
  if (a.dokumenttyp === null) await tx.delete(dokumentDokumenttypen).where(eq(dokumentDokumenttypen.dokumentId, id));
  else if (a.dokumenttyp)
    await tx
      .insert(dokumentDokumenttypen)
      .values({ dokumentId: id, dokumenttypId: a.dokumenttyp })
      .onConflictDoUpdate({
        target: dokumentDokumenttypen.dokumentId,
        set: { dokumenttypId: a.dokumenttyp, geaendertAm: sql`now()` },
        // Gleicher Typ: keine Änderung, kein Eintrag im Audit-Log
        setWhere: sql`${dokumentDokumenttypen.dokumenttypId} is distinct from excluded.dokumenttyp_id`,
      });
  if (a.korrespondent !== undefined) await korrespondentSetzen(tx, id, a.korrespondent);
  for (const { feldId, spalten } of values) {
    const fieldCondition = and(eq(feldwerte.dokumentId, id), eq(feldwerte.feldId, feldId));
    if (!spalten) await tx.delete(feldwerte).where(fieldCondition);
    else
      await tx
        .insert(feldwerte)
        .values({ dokumentId: id, feldId, ...spalten })
        .onConflictDoUpdate({
          target: [feldwerte.dokumentId, feldwerte.feldId],
          set: { ...spalten, geaendertAm: sql`now()` },
          setWhere: sql`(${feldwerte.wertText}, ${feldwerte.wertZahl}, ${feldwerte.wertDatum}, ${feldwerte.wertBool})
            is distinct from (excluded.wert_text, excluded.wert_zahl, excluded.wert_datum, excluded.wert_bool)`,
        });
  }
  if (!a.einordnung) return { eingeordnet: false };
  const { nurOffene, ...classification } = a.einordnung;
  if (nurOffene && (await aktuelle(tx, id))) return { eingeordnet: false };
  await einordnenIn(
    tx,
    id,
    {
      ...classification,
      entstanden: classification.entstanden === "eingang" ? receivedDate : classification.entstanden,
    },
    scope,
  );
  return { eingeordnet: true };
}

/**
 * Ändert ein oder mehrere Dokumente in einer Transaktion. Jedes Dokument läuft in einem Savepoint, damit sein Fehler
 * im Ergebnis steht; scheitert eines, wird am Ende alles zurückgerollt (ok: false), sonst gilt alles (ok: true).
 * Eine ungültige Änderung (unbekannter Tag, falscher Wert) wirft vorab einen Konflikt.
 */
export async function applyBulkOrganizationChange(
  db: Datenbank,
  ids: string[],
  a: OrganizationChangeInput,
  actor: string,
  /** Die Sicht eines Mitarbeiters: Jedes Dokument muss danach noch darin liegen (server/zugang/sicht.ts) */
  scope?: Sicht,
): Promise<{ ok: boolean; ergebnisse: BulkResult[] }> {
  const results: BulkResult[] = [];
  const rollback = Symbol("zurück");
  try {
    await mitAkteur(db, actor, async (tx) => {
      const values = await prepareChange(tx, a);
      for (const id of [...new Set(ids)]) {
        try {
          const r = await tx.transaction(async (sp) => {
            const r = await applyChange(sp as Tx, id, a, values, scope);
            await imSichtbereichBleiben(sp as Tx, id, scope);
            return r;
          });
          results.push({ id, ok: true, eingeordnet: r.eingeordnet });
        } catch (err) {
          results.push({ id, ok: false, fehler: errorMessage(err) });
        }
      }
      if (results.some((e) => !e.ok)) throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
    return { ok: false, ergebnisse: results };
  }
  return { ok: true, ergebnisse: results };
}

/** Prüft eine Änderung, ohne sie anzuwenden (Aktionen eines Workflows beim Anlegen); wirft einen Konflikt */
export async function validateOrganizationChange(tx: Tx, a: OrganizationChangeInput): Promise<void> {
  await prepareChange(tx, a);
}

/** Wendet eine Änderung in einer laufenden Transaktion mit Akteur auf ein Dokument an (Aktionen eines Workflows) */
export async function applyOrganizationChange(
  tx: Tx,
  id: string,
  a: OrganizationChangeInput,
): Promise<{ eingeordnet: boolean }> {
  return applyChange(tx, id, a, await prepareChange(tx, a));
}

/** Ob ein Dokument existiert (für 404 vor einer Änderung) */
export async function documentExists(db: Datenbank, id: string): Promise<boolean> {
  return (await db.select({ id: dokumente.id }).from(dokumente).where(eq(dokumente.id, id))).length > 0;
}
