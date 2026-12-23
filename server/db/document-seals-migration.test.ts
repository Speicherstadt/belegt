import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONS_DIR, runMigrations } from "./migrations.ts";

/*
 * Umstellung eines Bestands auf Siegel über Dokumente (drizzle/0060_siegel_dokumente.sql): Kein Siegel wird neu
 * ausgestellt, jeder Befund bleibt, wie er war, neue Siegel bekommen Format 1, und der Abgleich findet danach eine an den
 * Triggern vorbei geänderte Zeile, ob ihr Siegel aus der Zeit vor oder nach der Umstellung stammt.
 */
describe.skipIf(!testDatenbankUrl)("Migration auf Siegel über Dokumente", () => {
  const url = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_siegel`;
  const targetUrl = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let folder: string;
  let sql: postgres.Sql;

  async function admin<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    const a = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    try {
      return await f(a);
    } finally {
      await a.end();
    }
  }

  const insertDocument = (n: number) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
                           values (${String(n).repeat(64).slice(0, 64)}, 1, 'application/pdf', ${`d${n}.pdf`}, 'upload')
                           returning id`;
      return d!.id as string;
    });
  // Binärdaten im Siegel: token ist bytea
  const insertTimestamp = (n: number) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      await tx`insert into zeitstempel (seq, hash, dienst, zeit, seriennummer, token)
               values (${n}, ${"ab".repeat(32)}, 'https://tsa.example', now(), ${`S${n}`}, ${Buffer.from(`token ${n}`)})`;
    });
  // Ein Eingriff an den Triggern vorbei, wie ihn nur ein Superuser kann
  const simulateOutOfBandWrite = (statement: string) =>
    sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx.unsafe(statement);
    });
  const findings = () =>
    sql`select art, tabelle, zeile, befund from belegt_integrity_problems(100) order by 1, 2, 3, 4`;

  beforeAll(async () => {
    await admin(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    // Stand vor dieser Migration: dieselben Dateien, das Journal ohne 0060 und alles danach
    folder = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONS_DIR, folder, { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta", "_journal.json"), "utf8"));
    const lastMigration = journal.entries.findIndex((e: { tag: string }) => e.tag === "0060_siegel_dokumente");
    await writeFile(
      join(folder, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, lastMigration) }),
    );
    await runMigrations(targetUrl, folder);
    sql = postgres(targetUrl, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql?.end();
    await admin((a) => a`drop database if exists ${a(name)} with (force)`);
    await rm(folder, { recursive: true, force: true });
  });

  it("stellt um, ohne ein Siegel neu auszustellen, behält jeden Befund und gleicht danach ab", async () => {
    const [previous, damaged] = [await insertDocument(1), await insertDocument(2)];
    await insertTimestamp(1);
    await insertTimestamp(2);
    // Schon vor der Umstellung gebrochen: Der Befund bleibt derselbe
    await simulateOutOfBandWrite(`update zeitstempel set dienst = 'manipuliert' where seriennummer = 'S2'`);
    await simulateOutOfBandWrite(`update dokumente set dateiname = 'vorher-geaendert.pdf' where id = '${damaged}'`);
    const before = await findings();
    expect(before.map((b) => `${b.art} ${b.tabelle}`)).toEqual(["siegel dokumente", "siegel zeitstempel"]);
    const sealsBefore = await sql`select id, digest from seals order by id`;

    await runMigrations(targetUrl);

    expect(await findings()).toEqual(before);
    expect(await sql`select id, digest from seals order by id`).toEqual(sealsBefore);
    expect(await sql`select distinct format from seals`).toEqual([{ format: 0 }]);
    expect(await sql`select count(*)::int as n from seal_documents`).toEqual([{ n: sealsBefore.length }]);
    expect(await sql`select to_regclass('sealed_tables') as t`).toEqual([{ t: null }]);
    const [notice] =
      await sql`select actor from audit_log where table_name = 'seal_documents' order by seq desc limit 1`;
    expect(notice).toEqual({ actor: "system:migration" });

    // Neue Siegel bekommen Format 1, ohne neuen Befund
    const created = await insertDocument(3);
    await insertTimestamp(3);
    expect(await findings()).toEqual(before);
    expect(await sql`select format from seals where row_id = ${created}`).toEqual([{ format: 1 }]);

    // Abgleich: ein Eingriff an einer Zeile mit Siegel aus Format 0 und an einer aus Format 1
    await simulateOutOfBandWrite(
      `update dokumente set dateiname = 'gefaelscht.pdf' where id in ('${previous}', '${created}')`,
    );
    const reconciliation = (await findings()).filter((b) => b.art === "abgleich");
    expect(reconciliation.map((b) => b.zeile).sort()).toEqual([previous, created].sort());
    expect(new Set(reconciliation.map((b) => b.befund))).toEqual(new Set(["Tabellen weichen vom Dokument ab"]));
  });
});
