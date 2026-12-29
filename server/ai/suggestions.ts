import { asc, eq, inArray, sql } from "drizzle-orm";
import { contentForDocument, documentText, READABLE_MIME_TYPES } from "../content/content.ts";
import type { Database } from "../db/client.ts";
import { aiSuggestionsTable, correspondentsTable, documentTypesTable, tags } from "../db/schema.ts";
import { LEGACY_OFFICE_MIME_TYPES } from "../documents/mime-type.ts";
import { loadDocumentMail } from "../mail/mail-import.ts";
import { type AiConfig, askAi, type FetchFn, ModelSuggestion } from "./ai.ts";

const LEGACY_OFFICE_TYPES = sql`array[${sql.join(
  Object.values(LEGACY_OFFICE_MIME_TYPES).map((m) => sql`${m}`),
  sql`, `,
)}]::text[]`;

/**
 * Erzeugt Vorschläge für Dokumente im Eingang (nicht eingeordnet, nicht gelöscht), sobald ihr Inhalt gelesen ist. Läuft
 * im Worker; ein Fehler wird festgehalten, damit dasselbe Dokument nicht in jedem Lauf wieder scheitert. Den Text alter
 * Office-Formate (.doc, .xls, .ppt, .rtf) gibt es nur aus der Ansicht: Mit vorschau (VORSCHAU_URL gesetzt) wartet der
 * Vorschlag auf sie, ohne käme er nie.
 */
export async function createAiSuggestions(
  db: Database,
  config: AiConfig,
  {
    stapel: batchSize = 5,
    abfragen: fetchFn,
    vorschau: preview = false,
  }: { stapel?: number; abfragen?: FetchFn; vorschau?: boolean } = {},
) {
  const pending = await db.execute<{
    id: string;
    dateiname: string | null;
    mime_type: string;
    eingegangen_am: Date;
  }>(sql`
    select d.id, d.dateiname, d.mime_type, d.eingegangen_am from dokumente d
     where not exists (select 1 from einordnungen e where e.dokument_id = d.id)
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
       and not exists (select 1 from ki_vorschlaege k where k.dokument_id = d.id)
       -- Was der Worker liest (PDF, XML, Office, Text, Bilder), erst, wenn sein Text da ist
       and (not d.mime_type = any(${sql`array[${sql.join(
         [...READABLE_MIME_TYPES, "image/jpeg", "image/png", "image/webp"].map((m) => sql`${m}`),
         sql`, `,
       )}]::text[]`})
            or exists (select 1 from inhalte i where i.dokument_id = d.id))
       -- Alte Office-Formate mit Vorschau-Dienst, erst wenn die Ansicht da ist (mit Text) oder scheiterte
       and (not ${preview} or not d.mime_type = any(${LEGACY_OFFICE_TYPES})
            or exists (select 1 from ansichten a where a.dokument_id = d.id))
     order by d.eingegangen_am limit ${batchSize}`);
  let created = 0;
  let failed = 0;
  // Das Modell wählt nur aus vorhandenen Tags und Dokumenttypen (höchstens je 200)
  const choices = pending.length
    ? {
        tags: (await db.select({ name: tags.name }).from(tags).orderBy(asc(tags.name)).limit(200)).map((t) => t.name),
        dokumenttypen: (
          await db
            .select({ name: documentTypesTable.name })
            .from(documentTypesTable)
            .orderBy(asc(documentTypesTable.name))
            .limit(200)
        ).map((t) => t.name),
        korrespondenten: (
          await db
            .select({ name: correspondentsTable.name })
            .from(correspondentsTable)
            .orderBy(asc(correspondentsTable.name))
            .limit(200)
        ).map((k) => k.name),
      }
    : undefined;
  for (const d of pending) {
    try {
      const [mail, content, text] = await Promise.all([
        loadDocumentMail(db, d.id),
        contentForDocument(db, d.id),
        documentText(db, d.id, 0, 6000),
      ]);
      const suggestion = await askAi(
        {
          dateiname: d.dateiname,
          typ: d.mime_type,
          eingang: new Date(d.eingegangen_am).toISOString().slice(0, 10),
          mail: mail ? { von: mail.von, betreff: mail.betreff, text: mail.text } : null,
          text: text?.text ?? "",
          erechnung: content?.erechnung
            ? {
                nummer: content.erechnung.nummer,
                datum: content.erechnung.datum,
                verkaeufer: content.erechnung.verkaeufer,
              }
            : null,
          auswahl: choices,
        },
        config,
        fetchFn,
      );
      await db.insert(aiSuggestionsTable).values({ dokumentId: d.id, vorschlag: suggestion, modell: config.modell });
      created++;
    } catch (err) {
      const message = (err instanceof Error ? err.message : "KI nicht erreichbar").split("\n")[0]!.slice(0, 300);
      await db
        .insert(aiSuggestionsTable)
        .values({ dokumentId: d.id, modell: config.modell, fehler: message })
        .onConflictDoNothing();
      failed++;
    }
  }
  return { erzeugt: created, fehler: failed };
}

/**
 * Der Vorschlag mit Tags, Dokumenttyp und Korrespondent, wie es sie heute gibt (IDs und Farben); was seitdem gelöscht
 * wurde, fällt weg
 */
export async function aiSuggestionFor(db: Database, documentId: string) {
  const [k] = await db.select().from(aiSuggestionsTable).where(eq(aiSuggestionsTable.dokumentId, documentId));
  if (!k?.vorschlag) return null;
  const v = ModelSuggestion.safeParse(k.vorschlag);
  if (!v.success) return null;
  const names = (v.data.tags ?? []).map((t) => t.toLowerCase());
  const [t, documentType, correspondent] = await Promise.all([
    names.length
      ? db
          .select({ id: tags.id, name: tags.name, farbe: tags.farbe })
          .from(tags)
          .where(inArray(sql`lower(${tags.name})`, names))
      : [],
    v.data.dokumenttyp
      ? db
          .select({ id: documentTypesTable.id, name: documentTypesTable.name })
          .from(documentTypesTable)
          .where(sql`lower(${documentTypesTable.name}) = lower(${v.data.dokumenttyp})`)
      : [],
    v.data.korrespondent
      ? db
          .select({ id: correspondentsTable.id, name: correspondentsTable.name })
          .from(correspondentsTable)
          .where(sql`lower(${correspondentsTable.name}) = lower(${v.data.korrespondent})`)
      : [],
  ]);
  const { tags: _t, dokumenttyp: _d, ...rest } = v.data;
  return {
    ...rest,
    modell: k.modell,
    // Ein Korrespondent, den es in der Liste gibt, kommt mit; einen neuen legt erst das Einordnen an
    ordnung:
      t.length || documentType[0] || correspondent[0]
        ? { tags: t, dokumenttyp: documentType[0] ?? null, korrespondent: correspondent[0] ?? null, felder: [] }
        : null,
  };
}
