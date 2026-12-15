import type { Fassung } from "./api-dokumente.ts";

/*
 * Was die Vorschau eines Dokuments zeigt (Seite des Dokuments, Aufnahme für die Demo): die Seiten eines PDFs, ein Bild
 * oder nichts.
 */

/** Breite des Seitenbilds ohne srcset; in ihr nimmt auch die Demo jede Seite auf und zeigt sie in jeder verlangten Breite */
export const STANDARD_BREITE = 900;

export type Vorschau = { art: "seiten"; fassung: Fassung } | { art: "bild" } | null;

/**
 * Bei Scans die durchsuchbare Fassung (ihr Text lässt sich markieren), bei PDFs das Original, bei Office-Dateien die
 * Ansicht; Bilder zeigt der Browser selbst, außer HEIC.
 */
export function vorschauVon(d: { mimeType: string; archivfassung: boolean; ansicht: boolean }): Vorschau {
  if (d.archivfassung) return { art: "seiten", fassung: "archivfassung" };
  if (d.mimeType === "application/pdf") return { art: "seiten", fassung: "original" };
  if (d.mimeType.startsWith("image/") && d.mimeType !== "image/heic") return { art: "bild" };
  return d.ansicht ? { art: "seiten", fassung: "ansicht" } : null;
}
