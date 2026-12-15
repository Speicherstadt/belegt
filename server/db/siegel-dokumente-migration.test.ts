import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONEN, migrieren } from "./migrieren.ts";

/*
 * Umstellung eines Bestands auf Siegel über Dokumente (drizzle/0060_siegel_dokumente.sql): Kein Siegel wird neu
 * ausgestellt, jeder Befund bleibt, wie er war, neue Siegel bekommen Format 1, und der Abgleich findet danach eine an den
 * Triggern vorbei geänderte Zeile, ob ihr Siegel aus der Zeit vor oder nach der Umstellung stammt.
 */
describe.skipIf(!testDatenbankUrl)("Migration auf Siegel über Dokumente", () => {
  const url = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_siegel`;
  const ziel = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let ordner: string;
  let sql: postgres.Sql;

  async function admin<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    const a = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    try {
      return await f(a);
    } finally {
      await a.end();
    }
  }

  const dokument = (n: number) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
                           values (${String(n).repeat(64).slice(0, 64)}, 1, 'application/pdf', ${`d${n}.pdf`}, 'upload')
                           returning id`;
      return d!.id as string;
    });
  // Binärdaten im Siegel: token ist bytea
  const zeitstempel = (n: number) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      await tx`insert into zeitstempel (seq, hash, dienst, zeit, seriennummer, token)
               values (${n}, ${"ab".repeat(32)}, 'https://tsa.example', now(), ${`S${n}`}, ${Buffer.from(`token ${n}`)})`;
    });
  // Ein Eingriff an den Triggern vorbei, wie ihn nur ein Superuser kann
  const vorbei = (befehl: string) =>
    sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx.unsafe(befehl);
    });
  const befunde = () => sql`select art, tabelle, zeile, befund from belegt_integrity_problems(100) order by 1, 2, 3, 4`;

  beforeAll(async () => {
    await admin(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    // Stand vor dieser Migration: dieselben Dateien, das Journal ohne 0060 und alles danach
    ordner = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, ordner, { recursive: true });
    const journal = JSON.parse(await readFile(join(ordner, "meta", "_journal.json"), "utf8"));
    const bis = journal.entries.findIndex((e: { tag: string }) => e.tag === "0060_siegel_dokumente");
    await writeFile(
      join(ordner, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, bis) }),
    );
    await migrieren(ziel, ordner);
    sql = postgres(ziel, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql?.end();
    await admin((a) => a`drop database if exists ${a(name)} with (force)`);
    await rm(ordner, { recursive: true, force: true });
  });

  it("stellt um, ohne ein Siegel neu auszustellen, behält jeden Befund und gleicht danach ab", async () => {
    const [alt, gebrochen] = [await dokument(1), await dokument(2)];
    await zeitstempel(1);
    await zeitstempel(2);
    // Schon vor der Umstellung gebrochen: Der Befund bleibt derselbe
    await vorbei(`update zeitstempel set dienst = 'manipuliert' where seriennummer = 'S2'`);
    await vorbei(`update dokumente set dateiname = 'vorher-geaendert.pdf' where id = '${gebrochen}'`);
    const vorher = await befunde();
    expect(vorher.map((b) => `${b.art} ${b.tabelle}`)).toEqual(["siegel dokumente", "siegel zeitstempel"]);
    const siegelVorher = await sql`select id, digest from seals order by id`;

    await migrieren(ziel);

    expect(await befunde()).toEqual(vorher);
    expect(await sql`select id, digest from seals order by id`).toEqual(siegelVorher);
    expect(await sql`select distinct format from seals`).toEqual([{ format: 0 }]);
    expect(await sql`select count(*)::int as n from seal_documents`).toEqual([{ n: siegelVorher.length }]);
    expect(await sql`select to_regclass('sealed_tables') as t`).toEqual([{ t: null }]);
    const [hinweis] =
      await sql`select actor from audit_log where table_name = 'seal_documents' order by seq desc limit 1`;
    expect(hinweis).toEqual({ actor: "system:migration" });

    // Neue Siegel bekommen Format 1, ohne neuen Befund
    const neu = await dokument(3);
    await zeitstempel(3);
    expect(await befunde()).toEqual(vorher);
    expect(await sql`select format from seals where row_id = ${neu}`).toEqual([{ format: 1 }]);

    // Abgleich: ein Eingriff an einer Zeile mit Siegel aus Format 0 und an einer aus Format 1
    await vorbei(`update dokumente set dateiname = 'gefaelscht.pdf' where id in ('${alt}', '${neu}')`);
    const abgleich = (await befunde()).filter((b) => b.art === "abgleich");
    expect(abgleich.map((b) => b.zeile).sort()).toEqual([alt, neu].sort());
    expect(new Set(abgleich.map((b) => b.befund))).toEqual(new Set(["Tabellen weichen vom Dokument ab"]));
  });
});
