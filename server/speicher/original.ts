import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { inArray, like, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Datenbank } from "../db/client.ts";
import { ansichten, archivfassungen, erechnungPruefungen, inhalte, vorschaubilder } from "../db/schema.ts";
import { unavailable } from "../unavailable.ts";

type Env = { db: Datenbank; speicher: Dateispeicher };

const FINDINGS = {
  fehlt: "Datei fehlt im Speicher",
  beschädigt: "Datei im Speicher beschädigt",
  // Sie liegt da, aber Lesen scheitert (Rechte, defekter Datenträger, S3 lehnt ab)
  ok: "Datei im Speicher nicht lesbar",
};

/**
 * Ob der Speicher andere Originale liefert. Ein nicht eingehängtes Netzlaufwerk ist ein leerer Ordner: Dort „fehlt“ jede
 * Datei. Gefragt werden die neuesten beiden und vier kleine aus einer Stichprobe, damit wenige defekte nicht täuschen.
 */
async function deliversOthers({ db, speicher }: Env, sha256: string): Promise<boolean> {
  const others = await db.execute<{ sha256: string }>(sql`
    with d as materialized (
      select sha256, groesse, eingegangen_am from dokumente d where sha256 <> ${sha256}
         and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null))
    (select sha256 from d order by eingegangen_am desc limit 2)
    union (select sha256 from (select * from d order by random() limit 20) s order by groesse limit 4)`);
  return Promise.any(others.map((o) => speicher.laden(o.sha256))).then(
    () => true,
    () => false,
  );
}

/**
 * Das Original für den Worker (Text, Vorschaubild, Ansicht, Archivfassung, E-Rechnung). Lässt sich nur diese Datei nicht
 * lesen, steht das am Dokument und hält die übrigen nicht auf; liefert der Speicher auch keine andere, ist er weg, und es
 * wirft unavailable.
 */
export async function loadOriginal(env: Env, sha256: string): Promise<Uint8Array> {
  const load = () =>
    env.speicher.laden(sha256).then(
      (bytes) => new Uint8Array(bytes),
      () => null,
    );
  const first = await load();
  if (first) return first;
  if (!(await deliversOthers(env, sha256))) throw unavailable("Speicher nicht erreichbar");
  // Noch einmal: War es nur eine kurze Störung, ist sie jetzt vorbei
  const second = await load();
  if (second) return second;
  throw new Error(FINDINGS[await env.speicher.pruefen(sha256).catch(() => "ok" as const)]);
}

/**
 * Gibt Dokumente wieder frei, an denen ein Fehler des Speichers steht: Die Datei kann wieder da sein, oder der
 * Datenträger war voll oder S3 weg (so hielt Belegt es bis 0.1.4 fest). Läuft im Worker stündlich; was noch immer nicht
 * geht, steht danach wieder da. Gibt die Zahl der Einträge zurück.
 */
export async function retryStorageErrors(db: Datenbank): Promise<number> {
  const storageError = (text: PgColumn | SQL) =>
    or(
      inArray(sql`${text}`, Object.values(FINDINGS)),
      like(sql`${text}`, "S3 Lesen: %"),
      like(sql`${text}`, "ENOSPC: %"),
    );
  const release = async (table: PgTable, text: PgColumn | SQL) =>
    (await db.delete(table).where(storageError(text)).returning({ one: sql`1` })).length;
  const counts = await Promise.all([
    release(inhalte, inhalte.fehler),
    release(vorschaubilder, vorschaubilder.fehler),
    release(ansichten, ansichten.fehler),
    release(archivfassungen, archivfassungen.fehler),
    release(erechnungPruefungen, sql`${erechnungPruefungen.meldungen} -> 0 ->> 'text'`),
  ]);
  return counts.reduce((sum, n) => sum + n, 0);
}
