import type { Zeitraum } from "../zugang/einladungen.ts";
import { EIGENES_KONTO } from "../zugang/konto.ts";

/**
 * Prüferzugang (Z1, GoBD Rz. 165): nur lesen, nur Dokumente des freigegebenen Zeitraums, nur Archiv und Prüfung.
 * Ein Dokument gehört zum Zeitraum nach belegt_dokument_tag (Entstehung, sonst Eingang), wie beim Z3-Export.
 */

const ALLOWED_ROUTES = [
  /^\/api\/ich$/,
  /^\/api\/start$/,
  /^\/api\/dokumente$/,
  /^\/api\/dokumente\/[^/]+(\/(datei|ansicht|archivfassung|inhalt|mail|verlauf|nachweis|nachweis\.pdf|vorschaubild|ableitungen|aehnliche|seiten|seiten\/\d+|seiten\/\d+\/text|suche))?$/,
  /^\/api\/(tags|dokumenttypen|korrespondenten|felder)$/,
  /^\/api\/export$/,
  /^\/api\/pruefung$/,
  /^\/api\/kette$/,
  /^\/api\/zeitstempel(\/[^/]+\/token)?$/,
];

/**
 * Seine eigenen gespeicherten Ansichten und die Kacheln seiner Startseite pflegt auch der Prüfer; sie zeigen nur, was er
 * ohnehin sieht
 */
const PERSONAL_VIEW_ROUTES = /^\/api\/(ansichten(\/[^/]+)?|start\/kacheln)$/;

export const auditorMayAccess = (method: string, path: string): boolean =>
  PERSONAL_VIEW_ROUTES.test(path) ||
  EIGENES_KONTO.test(path) ||
  ((method === "GET" || method === "HEAD") && ALLOWED_ROUTES.some((r) => r.test(path)));

/** Sammelaufrufe unter /api/dokumente/, die kein einzelnes Dokument meinen; ihre IDs prüft die Route selbst */
const BATCH_ACTIONS = new Set(["sammeln", "zusammenfuegen", "zip"]);

/** Die Dokument-ID eines Pfads unter /api/dokumente/:id, sonst null */
export const documentIdInPath = (path: string): string | null => {
  const id = /^\/api\/dokumente\/([^/]+)/.exec(path)?.[1] ?? null;
  return id && !BATCH_ACTIONS.has(id) ? id : null;
};

/** Der Zeitraum aus dem Zugang; ohne beide Tage (ältere Zugänge) ein leerer, in dem nichts liegt */
export const parseAuditorDateRange = (from: unknown, until: unknown): Zeitraum =>
  typeof from === "string" && typeof until === "string" && from <= until
    ? { von: from, bis: until }
    : { von: "9999-12-31", bis: "0001-01-01" };

/** Schnittmenge zweier Zeiträume oder null, wenn sie sich nicht überschneiden */
export function intersectDateRanges(a: Zeitraum, b: Zeitraum): Zeitraum | null {
  // Tage als JJJJ-MM-TT lassen sich als Text sortieren
  const from = [a.von, b.von].sort()[1]!;
  const until = [a.bis, b.bis].sort()[0]!;
  return from <= until ? { von: from, bis: until } : null;
}
