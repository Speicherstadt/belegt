import { type SQL, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { runWithoutJit } from "../db/run-without-jit.ts";
import { type Sicht, sichtBedingung } from "../zugang/sicht.ts";

/** Zuordnungen von Dokumenten und die Spalte, die den Eintrag der Liste nennt */
const ASSIGNMENTS = {
  tags: sql.raw("select dokument_id, tag_id as entry from dokument_tags"),
  dokumenttypen: sql.raw("select dokument_id, dokumenttyp_id as entry from dokument_dokumenttypen"),
  korrespondenten: sql.raw("select dokument_id, korrespondent_id as entry from dokument_korrespondenten"),
};

/**
 * Wie viele Dokumente der Sicht jeder Eintrag einer Liste hat; ohne Dokument fehlt er. Einmal gruppiert für die ganze
 * Liste: Je Eintrag gezählt, rechnete Postgres die Sicht bei vielen Einträgen für jeden von vorn aus, sekundenlang
 */
export async function documentCounts(
  db: Datenbank,
  list: keyof typeof ASSIGNMENTS,
  sicht?: Sicht,
  condition: SQL = sql`true`,
): Promise<(id: string) => number> {
  const rows = await runWithoutJit<{ entry: string; count: string }>(
    db,
    sql`select x.entry, count(*) as count from (${ASSIGNMENTS[list]}) x
         where ${condition} and ${sichtBedingung("x.dokument_id", sicht)} group by x.entry`,
  );
  const counts = new Map([...rows].map((r) => [r.entry, Number(r.count)]));
  return (id) => counts.get(id) ?? 0;
}
