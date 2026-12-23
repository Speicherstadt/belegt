import type { PdfErrorCode } from "@speicherstadt/pdf";

/*
 * Der Leser für PDFs merkt sich nichts: Eine Seite, die an der Zeitgrenze scheitert, scheitert beim nächsten Aufruf
 * wieder und kostet wieder die volle Zeit, in der alle anderen warten. Der Merker hält eine Weile fest, woran ein
 * Auftrag scheiterte, damit die Antwort beim nächsten Mal sofort kommt. Nur im Speicher: Nach einem Neustart wird
 * einmal neu versucht.
 */

/** Liegt am Dokument und kommt wieder; busy und closed sind beim nächsten Versuch vorbei, eine fehlende Seite kostet nichts */
const PERSISTENT_ERRORS: ReadonlySet<PdfErrorCode> = new Set([
  "unreadable",
  "password",
  "too-large",
  "timeout",
  "memory",
  "crashed",
]);

export function createErrorCache({
  ttlMs = 10 * 60_000,
  max = 1000,
  now = Date.now,
}: {
  ttlMs?: number;
  max?: number;
  now?: () => number;
} = {}) {
  const entries = new Map<string, { code: PdfErrorCode; expiresAt: number; count: number }>();
  return {
    /** Woran einer dieser Aufträge zuletzt scheiterte; null, wenn nichts gemerkt oder die Dauer um ist */
    find(keys: string[]): PdfErrorCode | null {
      for (const key of keys) {
        const entry = entries.get(key);
        if (entry && entry.expiresAt >= now()) return entry.code;
        if (entry) entries.delete(key);
      }
      return null;
    },
    /** Hält den Fehler fest; das Ergebnis sagt, zum wievielten Mal innerhalb der Dauer (0: nicht gemerkt) */
    record(key: string, code: PdfErrorCode): number {
      if (!PERSISTENT_ERRORS.has(code)) return 0;
      const previous = entries.get(key);
      const count = previous && previous.expiresAt >= now() ? previous.count + 1 : 1;
      entries.delete(key);
      entries.set(key, { code, expiresAt: now() + ttlMs, count });
      // Eine Map behält die Reihenfolge des Einfügens: Der erste Schlüssel ist der älteste
      for (const oldest of entries.keys()) {
        if (entries.size <= max) break;
        entries.delete(oldest);
      }
      return count;
    },
  };
}

export type ErrorCache = ReturnType<typeof createErrorCache>;
