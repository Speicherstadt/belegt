import { eq, inArray, sql } from "drizzle-orm";
import type { LearnedSuggestion } from "../../shared/api/documents.ts";
import type { RetentionKind } from "../../shared/retention.ts";
import type { Datenbank } from "../db/client.ts";
import { dokumenttypen, klassifikator, korrespondenten, tags } from "../db/schema.ts";
import { attributeJoins, attributeText, textFor } from "../matching/attributes.ts";
import { fremdeMail, type Sicht, sichtBedingung } from "../zugang/sicht.ts";
import {
  type ClassifierModel,
  type PredictionMatch,
  predict,
  type TrainingExample,
  tokenize,
  train,
} from "./classifier.ts";

/*
 * Training und Vorschläge des Klassifikators (classifier.ts) mit der Datenbank. Gelernt wird im Worker aus den
 * eingeordneten, nicht gelöschten Dokumenten, sobald sich seit dem letzten Training etwas im Audit-Log getan hat. Das
 * Modell liegt in klassifikator: abgeleitet, jederzeit neu erzeugbar, nicht im Audit-Log, und mit jeder bestätigten
 * Löschung weg (belegt_inhalt_loeschen), damit die Wörter eines gelöschten Dokuments nicht im Modell bleiben.
 */

/** Höchstens so viele Beispiele, die neuesten zuerst */
const MAX_TRAINING_EXAMPLES = 5000;

/** Stand, aus dem gelernt wurde: der letzte Eintrag im Audit-Log (Einordnungen, Ordnung, Regeln, Löschungen) */
async function currentTrainingState(db: Datenbank): Promise<{ sequence: string; deletions: number }> {
  const [z] = await db.execute<{ seq: string | null; loeschungen: string }>(sql`
    select (select max(seq) from audit_log)::text as seq,
           (select count(*) from loeschungen where bestaetigt_am is not null) as loeschungen`);
  return { sequence: z?.seq ?? "0", deletions: Number(z?.loeschungen ?? 0) };
}

/** Eingeordnete, nicht gelöschte Dokumente mit Art und den Korrespondenten, Typen und Tags, die „automatisch“ lernen */
async function loadTrainingExamples(db: Datenbank): Promise<TrainingExample[]> {
  const rows = await db.execute<{
    text: string;
    art: string;
    korrespondent: string | null;
    dokumenttyp: string | null;
    tags: string[];
  }>(sql`
    select ${attributeText} as text, e.art,
           (select dk.korrespondent_id::text from dokument_korrespondenten dk
              join korrespondenten k on k.id = dk.korrespondent_id
             where dk.dokument_id = d.id and k.abgleich = 'automatisch') as korrespondent,
           (select dd.dokumenttyp_id::text from dokument_dokumenttypen dd
              join dokumenttypen ty on ty.id = dd.dokumenttyp_id
             where dd.dokument_id = d.id and ty.abgleich = 'automatisch') as dokumenttyp,
           array(select dt.tag_id::text from dokument_tags dt join tags t on t.id = dt.tag_id
                  where dt.dokument_id = d.id and t.abgleich = 'automatisch') as tags
      from dokumente d
      join lateral (select x.art from einordnungen x where x.dokument_id = d.id
                     order by x.erstellt_am desc, x.id desc limit 1) e on true
      ${attributeJoins}
     where not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am desc, d.id desc
     limit ${MAX_TRAINING_EXAMPLES}`);
  return [...rows].map((z) => ({
    words: tokenize(z.text),
    kind: z.art,
    correspondent: z.korrespondent,
    documentType: z.dokumenttyp,
    tags: z.tags,
  }));
}

/**
 * Lernt neu, wenn sich seit dem letzten Training etwas getan hat (oder es kein Modell gibt). Unter der Mindestmenge
 * gibt es kein Modell. Wird zwischen dem Lesen der Beispiele und dem Schreiben eine Löschung bestätigt, verwirft
 * Postgres das Modell (belegt_klassifikator_aktuell); der nächste Lauf lernt ohne das Dokument.
 */
export async function trainClassifier(
  db: Datenbank,
  { force = false }: { force?: boolean } = {},
): Promise<{ trained: boolean; examples: number }> {
  const { sequence, deletions } = await currentTrainingState(db);
  const [previous] = await db.select({ stand: klassifikator.stand }).from(klassifikator);
  if (!force && previous?.stand === sequence) return { trained: false, examples: 0 };
  const examples = await loadTrainingExamples(db);
  const model = train(examples);
  if (!model) {
    await db.delete(klassifikator);
    return { trained: false, examples: examples.length };
  }
  const row = {
    id: 1,
    modell: model,
    beispiele: examples.length,
    stand: sequence,
    loeschungen: deletions,
    trainiertAm: new Date(),
  };
  const saved = await db
    .insert(klassifikator)
    .values(row)
    .onConflictDoUpdate({ target: klassifikator.id, set: row })
    .returning({ id: klassifikator.id });
  return { trained: saved.length > 0, examples: examples.length };
}

/** Das Modell, je Prozess einmal je Training geladen */
let cachedModel: { trainedAt: number; model: ClassifierModel } | null = null;

async function loadModel(db: Datenbank): Promise<ClassifierModel | null> {
  const [training] = await db.select({ trainedAt: klassifikator.trainiertAm }).from(klassifikator);
  if (!training) {
    cachedModel = null;
    return null;
  }
  if (cachedModel?.trainedAt !== training.trainedAt.getTime()) {
    const [stored] = await db.select({ model: klassifikator.modell }).from(klassifikator);
    if (!stored) return null;
    cachedModel = { trainedAt: training.trainedAt.getTime(), model: stored.model as ClassifierModel };
  }
  return cachedModel.model;
}

type Explanation = Omit<PredictionMatch, "wert">;

const explanationOf = ({ sicherheit, anzahl, woerter }: PredictionMatch): Explanation => ({
  sicherheit,
  anzahl,
  woerter,
});

/**
 * Was der Klassifikator für ein Dokument vorschlägt, mit heutigen Namen. Korrespondenten, Typen und Tags, die es nicht
 * mehr gibt oder die nicht mehr „automatisch“ lernen, fallen weg. null ohne Modell oder ohne Vorschlag.
 */
export async function learnedSuggestionFor(db: Datenbank, documentId: string): Promise<LearnedSuggestion | null> {
  const model = await loadModel(db);
  if (!model) return null;
  const text = await textFor(db, documentId);
  if (text === null) return null;
  const v = predict(model, tokenize(text));
  const auto = sql`abgleich = 'automatisch'`;
  const [k, ty, t] = await Promise.all([
    v.korrespondent
      ? db
          .select({ id: korrespondenten.id, name: korrespondenten.name })
          .from(korrespondenten)
          .where(sql`${eq(korrespondenten.id, v.korrespondent.wert)} and ${auto}`)
      : [],
    v.dokumenttyp
      ? db
          .select({ id: dokumenttypen.id, name: dokumenttypen.name })
          .from(dokumenttypen)
          .where(sql`${eq(dokumenttypen.id, v.dokumenttyp.wert)} and ${auto}`)
      : [],
    v.tags.length
      ? db
          .select({ id: tags.id, name: tags.name, farbe: tags.farbe })
          .from(tags)
          .where(
            sql`${inArray(
              tags.id,
              v.tags.map((x) => x.wert),
            )} and ${auto}`,
          )
      : [],
  ]);
  const result: LearnedSuggestion = {
    // Gelernt aus einordnungen.art: der Check der Tabelle lässt nur Arten aus RETENTION_KINDS zu
    art: v.art ? { wert: v.art.wert as RetentionKind, ...explanationOf(v.art) } : null,
    korrespondent: k[0] && v.korrespondent ? { ...k[0], ...explanationOf(v.korrespondent) } : null,
    dokumenttyp: ty[0] && v.dokumenttyp ? { ...ty[0], ...explanationOf(v.dokumenttyp) } : null,
    tags: t.map((x) => ({ ...x, ...explanationOf(v.tags.find((y) => y.wert === x.id)!) })),
  };
  return result.art || result.korrespondent || result.dokumenttyp || result.tags.length ? result : null;
}

/**
 * Der gelernte Vorschlag für eine eingeschränkte Sicht (Prüfer, Mitarbeiter): anzahl zählt nur die Dokumente in der
 * Sicht (nicht gelöscht) mit dieser Art, diesem Korrespondenten, Typ oder Tag, und bei einem Anhang, dessen Mail die
 * Sicht nicht sieht, fallen die Wörter weg, denn sie können aus Absender und Betreff der Mail stammen (attributeText)
 */
export async function restrictLearnedSuggestionToScope(
  db: Datenbank,
  documentId: string,
  v: LearnedSuggestion | null,
  scope: Sicht | undefined,
): Promise<LearnedSuggestion | null> {
  if (!v || !scope) return v;
  const countVisible = async (documentIds: ReturnType<typeof sql>) =>
    Number(
      (
        await db.execute<{ n: string }>(sql`select count(*) as n from (${documentIds}) x(id)
      where not exists (select 1 from loeschungen l where l.dokument_id = x.id and l.bestaetigt_am is not null)
        and ${sichtBedingung("x.id", scope)}`)
      )[0]?.n ?? 0,
    );
  const [hiddenMail] = await db.execute<{ ja: boolean }>(
    sql`select ${fremdeMail("d.id", scope)} as ja from dokumente d where d.id = ${documentId}`,
  );
  const adjustExplanation = async <T extends Explanation>(e: T, documentIds: ReturnType<typeof sql>): Promise<T> => ({
    ...e,
    anzahl: await countVisible(documentIds),
    woerter: hiddenMail?.ja ? [] : e.woerter,
  });
  return {
    art: v.art
      ? await adjustExplanation(
          v.art,
          sql`select d.id from dokumente d join lateral (select x.art from einordnungen x
          where x.dokument_id = d.id order by x.erstellt_am desc, x.id desc limit 1) e on true where e.art = ${v.art.wert}`,
        )
      : null,
    korrespondent: v.korrespondent
      ? await adjustExplanation(
          v.korrespondent,
          sql`select dokument_id from dokument_korrespondenten where korrespondent_id = ${v.korrespondent.id}`,
        )
      : null,
    dokumenttyp: v.dokumenttyp
      ? await adjustExplanation(
          v.dokumenttyp,
          sql`select dokument_id from dokument_dokumenttypen where dokumenttyp_id = ${v.dokumenttyp.id}`,
        )
      : null,
    tags: await Promise.all(
      v.tags.map((t) => adjustExplanation(t, sql`select dokument_id from dokument_tags where tag_id = ${t.id}`)),
    ),
  };
}

/** Wann und aus wie vielen Dokumenten zuletzt gelernt wurde (Verfahrensdokumentation); null ohne Modell */
export async function classifierStatus(db: Datenbank): Promise<{ trainedAt: Date; examples: number } | null> {
  const [z] = await db
    .select({ trainedAt: klassifikator.trainiertAm, examples: klassifikator.beispiele })
    .from(klassifikator);
  return z ?? null;
}
