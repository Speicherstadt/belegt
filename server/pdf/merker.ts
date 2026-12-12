import type { PdfErrorCode } from "@speicherstadt/pdf";

/*
 * Der Leser für PDFs merkt sich nichts: Eine Seite, die an der Zeitgrenze scheitert, scheitert beim nächsten Aufruf
 * wieder und kostet wieder die volle Zeit, in der alle anderen warten. Der Merker hält eine Weile fest, woran ein
 * Auftrag scheiterte, damit die Antwort beim nächsten Mal sofort kommt. Nur im Speicher: Nach einem Neustart wird
 * einmal neu versucht.
 */

/** Liegt am Dokument und kommt wieder; busy und closed sind beim nächsten Versuch vorbei, eine fehlende Seite kostet nichts */
const BLEIBEND: ReadonlySet<PdfErrorCode> = new Set([
  "unreadable",
  "password",
  "too-large",
  "timeout",
  "memory",
  "crashed",
]);

export function fehlerMerker({
  dauerMs = 10 * 60_000,
  max = 1000,
  jetzt = Date.now,
}: {
  dauerMs?: number;
  max?: number;
  jetzt?: () => number;
} = {}) {
  const gemerkt = new Map<string, { code: PdfErrorCode; bis: number; anzahl: number }>();
  return {
    /** Woran einer dieser Aufträge zuletzt scheiterte; null, wenn nichts gemerkt oder die Dauer um ist */
    bekannt(schluessel: string[]): PdfErrorCode | null {
      for (const s of schluessel) {
        const eintrag = gemerkt.get(s);
        if (eintrag && eintrag.bis >= jetzt()) return eintrag.code;
        if (eintrag) gemerkt.delete(s);
      }
      return null;
    },
    /** Hält den Fehler fest; das Ergebnis sagt, zum wievielten Mal innerhalb der Dauer (0: nicht gemerkt) */
    merken(schluessel: string, code: PdfErrorCode): number {
      if (!BLEIBEND.has(code)) return 0;
      const bisher = gemerkt.get(schluessel);
      const anzahl = bisher && bisher.bis >= jetzt() ? bisher.anzahl + 1 : 1;
      gemerkt.delete(schluessel);
      gemerkt.set(schluessel, { code, bis: jetzt() + dauerMs, anzahl });
      // Eine Map behält die Reihenfolge des Einfügens: Der erste Schlüssel ist der älteste
      for (const aeltester of gemerkt.keys()) {
        if (gemerkt.size <= max) break;
        gemerkt.delete(aeltester);
      }
      return anzahl;
    },
  };
}

export type FehlerMerker = ReturnType<typeof fehlerMerker>;
