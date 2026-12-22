import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { dateienPruefen, pruefen } from "../dokumente/dokumente.ts";
import { readEnv } from "../env.ts";
import { speicherAusEnv } from "../speicher/auswahl.ts";
import { auditReport } from "./report.ts";
import { formatAuditText } from "./text.ts";

/*
 * Die Prüfung von „Prüfung“ mit „Auch alle Dateien prüfen“ als Kommando, für den Test-Restore (deploy/backup):
 * Hash-Kette, Kopf und Siegel aus Postgres, dazu jedes Original im Speicher gegen seinen Hash.
 *
 *   bun server/audit/cli.ts
 *
 * Mit --text statt JSON eine Zeile auf Deutsch (für backup_status).
 *
 * Datenbank aus DATABASE_URL oder den Variablen PGHOST, PGPORT, PGUSER, PGPASSWORD und PGDATABASE; Dateien aus
 * DOCUMENTS_DIR oder S3 (S3_ENDPUNKT …), wie beim Server. Schreibt eine Zeile JSON und endet mit 0, wenn alles stimmt,
 * mit 1 bei Befunden. Ändert nichts.
 */
const env = readEnv();
const sql = env.DATABASE_URL
  ? postgres(env.DATABASE_URL, { max: 2, onnotice: () => {} })
  : postgres({ max: 2, onnotice: () => {} });
try {
  const db = drizzle(sql);
  const { speicher } = speicherAusEnv(env);
  const report = await auditReport(db);
  const findings = await pruefen(db);
  const files = await dateienPruefen({ db, speicher });
  const allFindings = [...findings, ...files.befunde];
  const result = {
    ok: allFindings.length === 0,
    befunde: allFindings,
    dokumente: report.dokumente,
    siegel: report.siegel,
    protokoll: report.protokoll,
    dateienGeprueft: files.geprueft,
    pruefwert: report.pruefwert,
  };
  console.log(process.argv.includes("--text") ? formatAuditText(result) : JSON.stringify(result));
  process.exitCode = allFindings.length === 0 ? 0 : 1;
} finally {
  await sql.end();
}
