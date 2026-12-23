import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { type MatchAlgorithm, type MatchingRule, matchesText } from "../../shared/matching.ts";
import type { Datenbank } from "../db/client.ts";
import { correspondentsTable, documentTypesTable, organizationSuggestionsTable, tags } from "../db/schema.ts";
import { ocrVerfuegbar } from "../inhalt/ocr.ts";
import type { AufgeloesterVorschlag } from "../ordnung/vorschlag.ts";
import { attributeJoins, attributeText, textReady } from "./attributes.ts";
import { regexSearch } from "./regex.ts";

/*
 * Zuordnungsregeln auswerten (docs/ordnung.md#zuordnungsregeln): einmal je Dokument im Eingang, sobald sein Text
 * gelesen ist, im Worker. Das Ergebnis ist ein Vorschlag in zuordnung_vorschlaege; gesetzt wird nichts. Ändert sich
 * eine Regel, löscht Postgres die Vorschläge der Dokumente im Eingang (Trigger aus 0040), und der Worker wertet neu aus.
 */

interface MatchTarget extends MatchingRule {
  id: string;
  name: string;
}

export const MatchingSuggestion = z.object({
  korrespondent: z.uuid().nullable(),
  dokumenttyp: z.uuid().nullable(),
  tags: z.array(z.uuid()),
  /** Namen der Regeln, deren regulärer Ausdruck das Zeitlimit überschritt oder ungültig war */
  uebersprungen: z.array(z.string()).default([]),
});
export type MatchingSuggestion = z.infer<typeof MatchingSuggestion>;

export interface RuleSet {
  korrespondenten: MatchTarget[];
  dokumenttypen: MatchTarget[];
  tags: MatchTarget[];
}

const WITH_RULE: MatchAlgorithm[] = ["irgendein_wort", "alle_woerter", "exakt", "regex", "unscharf"];

/** Korrespondenten, Dokumenttypen und Tags mit einer Regel (ohne „keiner“ und „automatisch“), nach Namen */
export async function loadRuleSet(db: Datenbank): Promise<RuleSet> {
  const columns = <T extends typeof correspondentsTable | typeof documentTypesTable | typeof tags>(t: T) =>
    db
      .select({
        id: t.id,
        name: t.name,
        abgleich: t.abgleich,
        abgleichText: t.abgleichText,
        grossKleinEgal: t.grossKleinEgal,
      })
      .from(t as typeof tags)
      .where(inArray(t.abgleich, WITH_RULE))
      .orderBy(asc(sql`lower(${t.name})`)) as Promise<MatchTarget[]>;
  const [k, d, t] = await Promise.all([columns(correspondentsTable), columns(documentTypesTable), columns(tags)]);
  return { korrespondenten: k, dokumenttypen: d, tags: t };
}

/** Ob die Regel eines Objekts auf den Text passt; regulär mit Zeitlimit, ein Fehler trifft nicht */
async function matches(o: MatchTarget, text: string, skipped: string[]): Promise<boolean> {
  const immediate = matchesText(o, text);
  if (immediate !== null) return immediate;
  if (o.abgleich !== "regex" || !o.abgleichText.trim()) return false;
  const r = await regexSearch(o.abgleichText.trim(), text, { grossKleinEgal: o.grossKleinEgal });
  if ("fehler" in r) {
    skipped.push(o.name);
    return false;
  }
  return r.treffer;
}

/**
 * Wertet alle Regeln gegen einen Text aus: der erste passende Korrespondent und Dokumenttyp (nach Namen), alle
 * passenden Tags. Paperless-ngx sammelt ebenso alle Treffer (match_correspondents, match_tags).
 */
export async function evaluate(r: RuleSet, text: string): Promise<MatchingSuggestion> {
  const skipped: string[] = [];
  const first = async (list: MatchTarget[]) => {
    for (const o of list) if (await matches(o, text, skipped)) return o.id;
    return null;
  };
  const correspondent = await first(r.korrespondenten);
  const documentType = await first(r.dokumenttypen);
  const matchingTags: string[] = [];
  for (const t of r.tags) if (await matches(t, text, skipped)) matchingTags.push(t.id);
  return { korrespondent: correspondent, dokumenttyp: documentType, tags: matchingTags, uebersprungen: skipped };
}

/**
 * Wertet die Regeln für Dokumente im Eingang aus (nicht eingeordnet, nicht gelöscht, Text gelesen), die noch keinen
 * Vorschlag haben. Auch ein leeres Ergebnis wird festgehalten, damit dasselbe Dokument nicht in jedem Lauf wiederkommt.
 */
export async function createMatchingSuggestions(
  db: Datenbank,
  { stapel: batchSize = 20, ocr = ocrVerfuegbar() }: { stapel?: number; ocr?: boolean } = {},
): Promise<{ ausgewertet: number; treffer: number }> {
  const pending = await db.execute<{ id: string; text: string }>(sql`
    select d.id, ${attributeText} as text from dokumente d ${attributeJoins}
     where not exists (select 1 from einordnungen e where e.dokument_id = d.id)
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
       and not exists (select 1 from zuordnung_vorschlaege z where z.dokument_id = d.id)
       and ${textReady(ocr)}
     order by d.eingegangen_am limit ${batchSize}`);
  if (!pending.length) return { ausgewertet: 0, treffer: 0 };
  const r = await loadRuleSet(db);
  let hits = 0;
  for (const d of pending) {
    const v = await evaluate(r, d.text);
    if (v.korrespondent || v.dokumenttyp || v.tags.length) hits++;
    // Ein Trigger verwirft den Vorschlag, wenn die Löschung inzwischen bestätigt ist
    await db.insert(organizationSuggestionsTable).values({ dokumentId: d.id, vorschlag: v }).onConflictDoNothing();
  }
  return { ausgewertet: pending.length, treffer: hits };
}

/** Der Vorschlag der Zuordnungsregeln mit heutigen Namen; was seitdem gelöscht wurde, fällt weg */
export async function matchingSuggestionFor(
  db: Datenbank,
  documentId: string,
): Promise<(AufgeloesterVorschlag & { uebersprungen: string[] }) | null> {
  const [z] = await db
    .select()
    .from(organizationSuggestionsTable)
    .where(eq(organizationSuggestionsTable.dokumentId, documentId));
  const v = MatchingSuggestion.safeParse(z?.vorschlag);
  if (!v.success) return null;
  const [t, documentType, correspondent] = await Promise.all([
    v.data.tags.length
      ? db
          .select({ id: tags.id, name: tags.name, farbe: tags.farbe })
          .from(tags)
          .where(inArray(tags.id, v.data.tags))
          .orderBy(asc(sql`lower(${tags.name})`))
      : [],
    v.data.dokumenttyp
      ? db
          .select({ id: documentTypesTable.id, name: documentTypesTable.name })
          .from(documentTypesTable)
          .where(eq(documentTypesTable.id, v.data.dokumenttyp))
      : [],
    v.data.korrespondent
      ? db
          .select({ id: correspondentsTable.id, name: correspondentsTable.name })
          .from(correspondentsTable)
          .where(eq(correspondentsTable.id, v.data.korrespondent))
      : [],
  ]);
  if (!t.length && !documentType[0] && !correspondent[0]) return null;
  return {
    tags: t,
    dokumenttyp: documentType[0] ?? null,
    korrespondent: correspondent[0] ?? null,
    felder: [],
    uebersprungen: v.data.uebersprungen,
  };
}

const ALGORITHM_TEXT: Record<MatchAlgorithm, string> = {
  keiner: "keine",
  irgendein_wort: "irgendein Wort aus",
  alle_woerter: "alle Wörter aus",
  exakt: "genau",
  regex: "regulärer Ausdruck",
  unscharf: "unscharf",
  automatisch: "gelernt",
};

/** Zuordnungsregeln in Worten für die Verfahrensdokumentation, je Korrespondent, Dokumenttyp und Tag eine Zeile */
export async function describeMatchingRules(db: Datenbank): Promise<string[]> {
  const r = await loadRuleSet(db);
  const line = (what: string) => (o: MatchTarget) =>
    `Zuordnungsregel ${what} „${o.name}“: ${ALGORITHM_TEXT[o.abgleich]} „${o.abgleichText}“${o.grossKleinEgal ? "" : " (Groß- und Kleinschreibung beachtet)"}`;
  return [
    ...r.korrespondenten.map(line("Korrespondent")),
    ...r.dokumenttypen.map(line("Dokumenttyp")),
    ...r.tags.map(line("Tag")),
  ];
}
