import type { LearnedSuggestion } from "../../shared/api/documents.ts";
import type { AufgeloesterVorschlag } from "../ordnung/vorschlag.ts";

/*
 * Reihenfolge der Vorschläge (docs/eingang.md#vorschläge): Regel vor Zuordnungsregel vor gelerntem Vorschlag vor
 * Sprachmodell. Regeln und Zuordnungsregeln hat der Inhaber selbst festgelegt; was sie schon vorschlagen, zeigt der
 * gelernte Vorschlag nicht noch einmal, auch nicht abweichend. Das Sprachmodell bleibt ein eigener Vorschlag mit Titel
 * und Datum und steht zuletzt.
 */

export function excludePreviouslySuggested(
  learned: LearnedSuggestion | null,
  previous: { art?: string | null; ordnung?: AufgeloesterVorschlag | null }[],
): LearnedSuggestion | null {
  if (!learned) return null;
  const hasKind = previous.some((v) => v.art);
  const hasCorrespondent = previous.some((v) => v.ordnung?.korrespondent);
  const hasDocumentType = previous.some((v) => v.ordnung?.dokumenttyp);
  const previousTagIds = new Set(previous.flatMap((v) => v.ordnung?.tags.map((t) => t.id) ?? []));
  const remaining: LearnedSuggestion = {
    art: hasKind ? null : learned.art,
    korrespondent: hasCorrespondent ? null : learned.korrespondent,
    dokumenttyp: hasDocumentType ? null : learned.dokumenttyp,
    tags: learned.tags.filter((t) => !previousTagIds.has(t.id)),
  };
  return remaining.art || remaining.korrespondent || remaining.dokumenttyp || remaining.tags.length ? remaining : null;
}
