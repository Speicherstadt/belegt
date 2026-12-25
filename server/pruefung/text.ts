import type { UnusedFiles } from "../../shared/api/operations.ts";
import { countLabel } from "../../shared/count.ts";

/** Eine Zeile für Menschen: was geprüft ist, oder die ersten Befunde */
export function alsText(e: {
  ok: boolean;
  befunde: { tabelle: string; zeile: string | null; seq: number | null; befund: string }[];
  dokumente: number;
  siegel: number;
  protokoll: number;
  dateienGeprueft: number;
  ohneDokument?: UnusedFiles;
}): string {
  if (!e.ok)
    return `${countLabel(e.befunde.length, "Befund", "Befunde")}: ${e.befunde
      .slice(0, 3)
      .map((b) => `${b.tabelle} ${b.zeile ?? b.seq ?? ""}: ${b.befund}`)
      .join("; ")}`;
  return `${countLabel(e.dokumente, "Dokument", "Dokumente")}, ${e.siegel} Siegel und ${countLabel(e.protokoll, "Eintrag", "Einträge")} der Kette geprüft, ${e.dateienGeprueft === 1 ? "1 Original gegen seinen" : `${e.dateienGeprueft} Originale gegen ihren`} Hash geprüft${e.ohneDokument?.anzahl ? `; im Speicher ${countLabel(e.ohneDokument.anzahl, "Datei", "Dateien")} ohne Dokument` : ""}`;
}
