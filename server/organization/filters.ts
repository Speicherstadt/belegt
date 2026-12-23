import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Feld } from "../ordnung/ordnung.ts";
import { Betrag, Datum } from "../ordnung/ordnung.ts";

/*
 * Filter der Archivliste nach Tags, Dokumenttyp, Korrespondent und eigenen Feldern. In der Abfrage von dokumente.ts ist d die Zeile
 * aus dokumente. Mehrere Tags: das Dokument hat alle (tagModus „alle“) oder mindestens einen („einer“); mehrere
 * Bedingungen: alle gelten.
 */

export interface FieldFilter {
  fieldId: string;
  isSet?: boolean;
  contains?: string;
  von?: number | string;
  bis?: number | string;
}

export interface OrganizationFilter {
  tags?: string[];
  /** „alle“ (Vorgabe): das Dokument hat jeden der Tags; „einer“: mindestens einen */
  tagMode?: "alle" | "einer";
  /** ID eines Dokumenttyps oder „ohne“ für Dokumente ohne Typ */
  documentType?: string;
  /** ID eines Korrespondenten oder „ohne“ für Dokumente ohne */
  correspondent?: string;
  fields?: FieldFilter[];
  /** Dokumente mit diesen Tags fallen weg */
  excludedTags?: string[];
  /** Nur Dokumente ohne jeden Tag */
  withoutTags?: boolean;
  /** Tag der Entstehung (wie die Sortierung „entstanden“) und Tag des Eingangs in Berlin, je JJJJ-MM-TT, Grenzen eingeschlossen */
  documentDateFrom?: string;
  documentDateTo?: string;
  receivedFrom?: string;
  receivedTo?: string;
}

const DATE_LIMIT_PARAMETERS = [
  ["entstandenVon", "documentDateFrom"],
  ["entstandenBis", "documentDateTo"],
  ["eingegangenVon", "receivedFrom"],
  ["eingegangenBis", "receivedTo"],
] as const;

const Id = z.uuid();

/**
 * Liest den Filter aus den Parametern einer Anfrage: tag (mehrfach), tagModus (alle oder einer), dokumenttyp,
 * korrespondent (ID oder „ohne“), feld.<id>=gesetzt,
 * feld.<id>.enthaelt, feld.<id>.von und feld.<id>.bis (Betrag in Cent oder „1.234,56“, Datum JJJJ-MM-TT, Zahl).
 * tagNicht (mehrfach, schließt aus), ohneTags=1 (nur ohne Tag),
 * entstandenVon, entstandenBis, eingegangenVon und eingegangenBis (JJJJ-MM-TT; von nach bis ist ein Fehler).
 * Unbekannte Felder und unpassende Werte sind ein Fehler (null), kein stilles Ignorieren.
 */
export function parseOrganizationFilter(
  parameters: Record<string, string[] | undefined>,
  fields: Feld[],
): OrganizationFilter | null {
  const tags = parameters.tag ?? [];
  if (!tags.every((t) => Id.safeParse(t).success)) return null;
  const excludedTags = parameters.tagNicht ?? [];
  if (!excludedTags.every((t) => Id.safeParse(t).success)) return null;
  const withoutTags = parameters.ohneTags?.[0];
  if (withoutTags !== undefined && withoutTags !== "1") return null;
  const tagMode = parameters.tagModus?.[0] ?? "alle";
  if (tagMode !== "alle" && tagMode !== "einer") return null;
  const documentType = parameters.dokumenttyp?.[0];
  if (documentType !== undefined && documentType !== "ohne" && !Id.safeParse(documentType).success) return null;
  const correspondent = parameters.korrespondent?.[0];
  if (correspondent !== undefined && correspondent !== "ohne" && !Id.safeParse(correspondent).success) return null;
  const dates: Partial<Record<(typeof DATE_LIMIT_PARAMETERS)[number][1], string>> = {};
  for (const [parameter, key] of DATE_LIMIT_PARAMETERS) {
    const value = parameters[parameter]?.[0];
    if (value === undefined || value === "") continue;
    const date = Datum.safeParse(value);
    if (!date.success) return null;
    dates[key] = date.data;
  }
  if (dates.documentDateFrom && dates.documentDateTo && dates.documentDateFrom > dates.documentDateTo) return null;
  if (dates.receivedFrom && dates.receivedTo && dates.receivedFrom > dates.receivedTo) return null;
  const filterByField = new Map<string, FieldFilter>();
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  for (const [key, values] of Object.entries(parameters)) {
    const match = /^feld\.([0-9a-f-]{36})(?:\.(enthaelt|von|bis))?$/i.exec(key);
    if (!match) continue;
    const field = fieldById.get(match[1]!.toLowerCase());
    const value = values?.[0] ?? "";
    if (!field) return null;
    const f = filterByField.get(field.id) ?? { fieldId: field.id };
    filterByField.set(field.id, f);
    const operator = match[2];
    if (!operator) {
      if (value !== "gesetzt") return null;
      f.isSet = true;
    } else if (operator === "enthaelt") {
      if (!["text", "link", "auswahl"].includes(field.typ) || !value.trim()) return null;
      f.contains = value.trim().slice(0, 200);
    } else {
      const bound = parseBound(field, value);
      if (bound === null) return null;
      f[operator as "von" | "bis"] = bound;
    }
  }
  return {
    ...(tags.length ? { tags: [...new Set(tags)], tagMode } : {}),
    ...(excludedTags.length ? { excludedTags: [...new Set(excludedTags)] } : {}),
    ...(withoutTags ? { withoutTags: true } : {}),
    ...(documentType ? { documentType } : {}),
    ...(correspondent ? { correspondent } : {}),
    ...(filterByField.size ? { fields: [...filterByField.values()] } : {}),
    ...dates,
  };
}

function parseBound(field: Feld, value: string): number | string | null {
  if (field.typ === "datum") return Datum.safeParse(value).data ?? null;
  if (field.typ === "betrag") return Betrag.safeParse(/^-?\d+$/.test(value) ? Number(value) : value).data ?? null;
  if (field.typ === "zahl") return /^-?\d{1,16}$/.test(value) ? Number(value) : null;
  return null;
}

const containsPattern = (t: string) => `%${t.replace(/[\\%_]/g, (z) => `\\${z}`)}%`;

/** SQL-Bedingung für den Filter; true ohne Filter */
export function organizationFilterCondition(f: OrganizationFilter | undefined): SQL {
  const clauses: SQL[] = [];
  const tagConditions = (f?.tags ?? []).map(
    (tag) => sql`exists (select 1 from dokument_tags dt where dt.dokument_id = d.id and dt.tag_id = ${tag}::uuid)`,
  );
  if (f?.tagMode === "einer" && tagConditions.length) clauses.push(sql`(${sql.join(tagConditions, sql` or `)})`);
  else clauses.push(...tagConditions);
  for (const tag of f?.excludedTags ?? [])
    clauses.push(
      sql`not exists (select 1 from dokument_tags dt where dt.dokument_id = d.id and dt.tag_id = ${tag}::uuid)`,
    );
  if (f?.withoutTags) clauses.push(sql`not exists (select 1 from dokument_tags dt where dt.dokument_id = d.id)`);
  if (f?.documentType === "ohne")
    clauses.push(sql`not exists (select 1 from dokument_dokumenttypen dd where dd.dokument_id = d.id)`);
  else if (f?.documentType)
    clauses.push(
      sql`exists (select 1 from dokument_dokumenttypen dd where dd.dokument_id = d.id and dd.dokumenttyp_id = ${f.documentType}::uuid)`,
    );
  if (f?.correspondent === "ohne")
    clauses.push(sql`not exists (select 1 from dokument_korrespondenten dk where dk.dokument_id = d.id)`);
  else if (f?.correspondent)
    clauses.push(
      sql`exists (select 1 from dokument_korrespondenten dk where dk.dokument_id = d.id and dk.korrespondent_id = ${f.correspondent}::uuid)`,
    );
  for (const ff of f?.fields ?? []) {
    const conditions: SQL[] = [sql`fw.dokument_id = d.id`, sql`fw.feld_id = ${ff.fieldId}::uuid`];
    if (ff.contains) conditions.push(sql`fw.wert_text ilike ${containsPattern(ff.contains)}`);
    for (const [bound, op] of [
      [ff.von, sql`>=`],
      [ff.bis, sql`<=`],
    ] as const) {
      if (bound === undefined) continue;
      conditions.push(
        typeof bound === "string" ? sql`fw.wert_datum ${op} ${bound}::date` : sql`fw.wert_zahl ${op} ${bound}::bigint`,
      );
    }
    clauses.push(sql`exists (select 1 from feldwerte fw where ${sql.join(conditions, sql` and `)})`);
  }
  if (f?.documentDateFrom) clauses.push(sql`belegt_dokument_tag(d.id) >= ${f.documentDateFrom}::date`);
  if (f?.documentDateTo) clauses.push(sql`belegt_dokument_tag(d.id) <= ${f.documentDateTo}::date`);
  const receivedDate = sql`(d.eingegangen_am at time zone 'Europe/Berlin')::date`;
  if (f?.receivedFrom) clauses.push(sql`${receivedDate} >= ${f.receivedFrom}::date`);
  if (f?.receivedTo) clauses.push(sql`${receivedDate} <= ${f.receivedTo}::date`);
  return clauses.length ? sql.join(clauses, sql` and `) : sql`true`;
}
