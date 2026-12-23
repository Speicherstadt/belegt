/*
 * Lernende Vorschläge ohne externen Dienst: ein naiver Bayes-Klassifikator über die Wörter der eigenen eingeordneten
 * Dokumente, in TypeScript und ohne Datenbank. Vorbild ist der Klassifikator von Paperless-ngx
 * (src/documents/classifier.py): Er lernt nur Korrespondenten, Dokumenttypen und Tags mit dem Algorithmus
 * „automatisch“ (MATCH_AUTO), alle anderen Dokumente zählen als „keiner“ (-1), und unter einer Mindestsicherheit gibt
 * es keinen Vorschlag (_predict_with_threshold). Statt eines neuronalen Netzes (MLPClassifier) nimmt Belegt naiven
 * Bayes, weil er sich erklären lässt: Wie viele Dokumente der Klasse er gesehen hat und welche Wörter den Ausschlag
 * gaben, steht im Vorschlag.
 *
 * Jedes Wort zählt je Dokument einmal (binarisiert). Die Sicherheit dämpft lange Dokumente auf eine wirksame Länge von
 * WIRKSAME_WOERTER, sonst wäre naiver Bayes bei vielen Wörtern immer fast sicher.
 */

/** Weniger eingeordnete Dokumente: kein Modell */
export const MIN_TRAINING_EXAMPLES = 10;
/** Eine Klasse (ein Korrespondent, eine Art …) braucht so viele Beispiele */
export const MIN_EXAMPLES_PER_CLASS = 3;
/** Sicherheit, ab der ein Vorschlag kommt */
export const CONFIDENCE_THRESHOLD = 0.8;
/** Größter Wortschatz; seltene Wörter (in nur einem Dokument) zählen nie */
export const MAX_VOCABULARY = 20_000;
const EFFECTIVE_WORD_COUNT = 20;

const STOP_WORDS = new Set(
  (
    "der die das den dem des ein eine einer eines einem einen und oder aber nicht mit von zu zum zur im in am an auf " +
    "aus bei für fuer ist sind war wird werden wurde hat haben sie er es wir ihr ich du sich als auch noch nur so wie " +
    "über ueber unter nach vor bis um durch ob dass wenn dann diese dieser dieses kein keine sehr mehr bitte ihre ihren " +
    "the and or of to in on at for is are was be by with from this that it as an not your you we our"
  ).split(" "),
);

/** Wörter eines Texts: klein, Unicode (NFC), mindestens ein Buchstabe, 2 bis 40 Zeichen, ohne Füllwörter, je eines */
export function tokenize(text: string): string[] {
  const seen = new Set<string>();
  for (const [w] of text
    .normalize("NFC")
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}]+/gu)) {
    if (w.length < 2 || w.length > 40 || !/\p{L}/u.test(w) || STOP_WORDS.has(w)) continue;
    seen.add(w);
  }
  return [...seen];
}

export type Target = "art" | "korrespondent" | "dokumenttyp";

export interface TrainingExample {
  words: string[];
  kind: string | null;
  /** Nur Korrespondenten, Dokumenttypen und Tags mit „automatisch“; alles andere ist null bzw. fehlt */
  correspondent: string | null;
  documentType: string | null;
  tags: string[];
}

/** Eine Klasse: wie viele Dokumente, die Summe ihrer Wörter und je Wort (Index im Wortschatz) die Zahl der Dokumente */
export interface ClassStatistics {
  wert: string;
  anzahl: number;
  summe: number;
  idx: number[];
  n: number[];
}

/**
 * Das Modell. df: in wie vielen Dokumenten jedes Wort vorkommt; die Restklasse „keiner“ (oder „ohne Tag“) ergibt sich
 * aus df und gesamt minus den Klassen, so steht sie nicht doppelt drin.
 */
export interface ClassifierModel {
  version: 1;
  gesamt: number;
  wortschatz: string[];
  df: number[];
  ziele: Record<Target, ClassStatistics[]>;
  /** Je Tag die Dokumente mit diesem Tag; ohne Tag ist der Rest */
  tags: ClassStatistics[];
}

function buildClassStatistics(value: string, docs: number[][]): ClassStatistics {
  const counts = new Map<number, number>();
  for (const d of docs) for (const i of d) counts.set(i, (counts.get(i) ?? 0) + 1);
  const idx = [...counts.keys()].sort((a, b) => a - b);
  const n = idx.map((i) => counts.get(i)!);
  return { wert: value, anzahl: docs.length, summe: n.reduce((a, b) => a + b, 0), idx, n };
}

/** Lernt aus Beispielen; null unter der Mindestmenge */
export function train(examples: TrainingExample[]): ClassifierModel | null {
  if (examples.length < MIN_TRAINING_EXAMPLES) return null;
  const df = new Map<string, number>();
  for (const b of examples) for (const w of b.words) df.set(w, (df.get(w) ?? 0) + 1);
  const vocabulary = [...df.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_VOCABULARY)
    .map(([w]) => w);
  const index = new Map(vocabulary.map((w, i) => [w, i]));
  const docs = examples.map((b) => b.words.flatMap((w) => (index.has(w) ? [index.get(w)!] : [])));
  const groupClasses = (targetOf: (b: TrainingExample) => string | null) => {
    const documentsByTarget = new Map<string, number[][]>();
    examples.forEach((b, i) => {
      const w = targetOf(b);
      if (w === null) return;
      const documents = documentsByTarget.get(w) ?? [];
      documents.push(docs[i]!);
      documentsByTarget.set(w, documents);
    });
    return [...documentsByTarget.entries()]
      .filter(([, d]) => d.length >= MIN_EXAMPLES_PER_CLASS)
      .map(([w, d]) => buildClassStatistics(w, d))
      .sort((a, b) => (a.wert < b.wert ? -1 : 1));
  };
  const allTags = [...new Set(examples.flatMap((b) => b.tags))];
  return {
    version: 1,
    gesamt: examples.length,
    wortschatz: vocabulary,
    df: vocabulary.map((w) => df.get(w)!),
    ziele: {
      art: groupClasses((b) => b.kind),
      korrespondent: groupClasses((b) => b.correspondent),
      dokumenttyp: groupClasses((b) => b.documentType),
    },
    // Ein Tag braucht Beispiele mit und ohne ihn
    tags: allTags
      .map((t) => {
        const tagged = examples.flatMap((b, i) => (b.tags.includes(t) ? [docs[i]!] : []));
        return tagged.length >= MIN_EXAMPLES_PER_CLASS && examples.length - tagged.length >= MIN_EXAMPLES_PER_CLASS
          ? buildClassStatistics(t, tagged)
          : null;
      })
      .filter((k): k is ClassStatistics => k !== null)
      .sort((a, b) => (a.wert < b.wert ? -1 : 1)),
  };
}

export interface PredictionMatch {
  wert: string;
  /** Sicherheit zwischen 0 und 1 */
  sicherheit: number;
  /** Aus so vielen Dokumenten dieser Klasse gelernt */
  anzahl: number;
  /** Wörter des Dokuments, die am meisten für die Klasse sprechen */
  woerter: string[];
}

export interface Prediction {
  art: PredictionMatch | null;
  korrespondent: PredictionMatch | null;
  dokumenttyp: PredictionMatch | null;
  tags: PredictionMatch[];
}

/** Zählung einer Klasse als dichte Abbildung Index → Zahl der Dokumente */
const classWordCounts = (k: Pick<ClassStatistics, "idx" | "n">) => new Map(k.idx.map((i, j) => [i, k.n[j]!]));

interface Candidate {
  value: string | null;
  documentCount: number;
  totalWordCount: number;
  wordCounts: Map<number, number>;
}

/** Restklasse: alle Dokumente, die in keiner der Klassen sind */
function remainingClass(m: ClassifierModel, classes: ClassStatistics[], counts: Map<number, number>[]): Candidate {
  const words = new Map<number, number>();
  let total = 0;
  m.df.forEach((df, i) => {
    const n = df - counts.reduce((sum, z) => sum + (z.get(i) ?? 0), 0);
    if (n > 0) {
      words.set(i, n);
      total += n;
    }
  });
  return {
    value: null,
    documentCount: m.gesamt - classes.reduce((sum, k) => sum + k.anzahl, 0),
    totalWordCount: total,
    wordCounts: words,
  };
}

/** Wahrscheinlichkeiten der Kandidaten für ein Dokument (Laplace-Glättung, gedämpft auf EFFECTIVE_WORD_COUNT) */
function scoreCandidates(m: ClassifierModel, candidates: Candidate[], doc: number[]): number[] {
  const v = m.wortschatz.length;
  const damping = Math.min(1, EFFECTIVE_WORD_COUNT / Math.max(1, doc.length));
  const scores = candidates.map((k) => {
    if (k.documentCount <= 0) return Number.NEGATIVE_INFINITY;
    const denominator = Math.log(k.totalWordCount + v);
    let score = 0;
    for (const i of doc) score += Math.log((k.wordCounts.get(i) ?? 0) + 1) - denominator;
    return Math.log(k.documentCount / m.gesamt) + damping * score;
  });
  const highest = Math.max(...scores);
  const exp = scores.map((p) => Math.exp(p - highest));
  const total = exp.reduce((a, b) => a + b, 0);
  return exp.map((e) => e / total);
}

/** Wörter des Dokuments, die in der Klasse viel häufiger sind als im Rest (Lift), die stärksten drei */
function explainMatch(m: ClassifierModel, k: Candidate, doc: number[]): string[] {
  const remainingCount = m.gesamt - k.documentCount;
  return doc
    .map((i) => {
      const n = k.wordCounts.get(i) ?? 0;
      const lift = (n + 1) / (k.documentCount + 2) / ((m.df[i]! - n + 1) / (remainingCount + 2));
      return { w: m.wortschatz[i]!, lift, n };
    })
    .filter((x) => x.n > 0 && x.lift > 1.5)
    .sort((a, b) => b.lift - a.lift || (a.w < b.w ? -1 : 1))
    .slice(0, 3)
    .map((x) => x.w);
}

function bestMatch(m: ClassifierModel, classes: ClassStatistics[], doc: number[]): PredictionMatch | null {
  if (!classes.length) return null;
  const counts = classes.map(classWordCounts);
  const candidates: Candidate[] = [
    ...classes.map((k, i) => ({
      value: k.wert,
      documentCount: k.anzahl,
      totalWordCount: k.summe,
      wordCounts: counts[i]!,
    })),
    remainingClass(m, classes, counts),
  ];
  const p = scoreCandidates(m, candidates, doc);
  const bestIndex = p.indexOf(Math.max(...p));
  const k = candidates[bestIndex]!;
  if (k.value === null || p[bestIndex]! < CONFIDENCE_THRESHOLD) return null;
  return { wert: k.value, sicherheit: p[bestIndex]!, anzahl: k.documentCount, woerter: explainMatch(m, k, doc) };
}

/** Was das Modell für die Wörter eines Dokuments vorschlägt; nur Klassen über der Schwelle */
export function predict(m: ClassifierModel, words: string[]): Prediction {
  const index = new Map(m.wortschatz.map((w, i) => [w, i]));
  const doc = [...new Set(words)].flatMap((w) => (index.has(w) ? [index.get(w)!] : []));
  return {
    art: bestMatch(m, m.ziele.art, doc),
    korrespondent: bestMatch(m, m.ziele.korrespondent, doc),
    dokumenttyp: bestMatch(m, m.ziele.dokumenttyp, doc),
    tags: m.tags.flatMap((t) => bestMatch(m, [t], doc) ?? []),
  };
}
