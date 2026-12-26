import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pruefen } from "../dokumente/dokumente.ts";
import { bypassTriggers, tablesContaining } from "../mail/test-mail-text.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONEN, migrieren } from "./migrieren.ts";

/*
 * Update eines gefüllten Archivs auf drizzle/0075_mail_texts.sql: Mails aus dem Bestand, auch gelöschte, behalten Zeile,
 * Siegel und Einträge, keine Tabelle wird umgeschrieben, und neue Mails bekommen ihren Text getrennt.
 */
describe.skipIf(!testDatenbankUrl)("Migration: Text der Mails getrennt vom Siegel", () => {
  const url = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_mail_texts`;
  const target = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let folder: string;
  let sql: postgres.Sql;

  async function admin(work: (sql: postgres.Sql) => Promise<unknown>) {
    const a = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await work(a);
    } finally {
      await a.end();
    }
  }
  /** Stand vor einer Migration: dieselben Dateien, das Journal ohne sie und alles danach */
  async function migrateBefore(tag: string) {
    const journal = JSON.parse(await readFile(join(MIGRATIONEN, "meta", "_journal.json"), "utf8"));
    const end = journal.entries.findIndex((e: { tag: string }) => e.tag === tag);
    expect(end).toBeGreaterThan(0);
    const entries = journal.entries.slice(0, end);
    await writeFile(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    await migrieren(target, folder);
  }
  const addMail = (n: number, text: string) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
        values (${String(n).padStart(64, "0")}, 1, 'message/rfc822', ${`m${n}.eml`}, 'mail') returning id`;
      await tx`insert into mails (dokument_id, verweise, an, betreff, text) values (${d!.id}, '{}', '{}', ${`M${n}`}, ${text})`;
      return d!.id as string;
    });
  const remove = async (id: string) => {
    await sql`insert into einordnungen (dokument_id, art, entstanden) values (${id}, 'frei', '2026-01-01')`;
    await sql`insert into loeschungen (dokument_id, beantragt_von, bestaetigt_von, bestaetigt_am) values (${id}, 'a', 'a', now())`;
  };
  const bodies = () =>
    sql`select m.betreff, b.text from belegt_mail_bodies() b join mails m using (dokument_id) order by 1`;
  const problems = () => pruefen(drizzle(sql));

  beforeAll(async () => {
    await admin(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    folder = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, folder, { recursive: true });
    sql = postgres(target, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql?.end();
    await admin((a) => a`drop database if exists ${a(name)} with (force)`);
    await rm(folder, { recursive: true, force: true });
  });

  it("lässt den Bestand, wie er ist, und trennt nur den Text neuer Mails", async () => {
    // Je eine Mail mit Siegel über die Zeile (Format 0), das Dokument (1) und mit Cc (2), dazu eine gelöschte
    await migrateBefore("0060_siegel_dokumente");
    const row = await addMail(1, "Zeilensiegel");
    await migrateBefore("0063_mail_zustellungen");
    await addMail(2, "Dokumentsiegel");
    await migrateBefore("0075_mail_texts");
    await addMail(3, "Kopiensiegel");
    await remove(await addMail(4, "Altgeheim"));
    await sql`insert into notizen (dokument_id, text, erstellt_von) select dokument_id, 'Notiz ' || betreff, 'a' from mails where betreff <> 'M4'`;
    await sql`insert into inhalte (dokument_id, text) select dokument_id, 'Inhalt ' || betreff from mails where betreff <> 'M4'`;
    await sql`analyze`;
    const statistics = async () =>
      (
        await sql`select tablename || '.' || attname as name from pg_stats
          where tablename in ('suchtexte', 'inhalte', 'notizen', 'notizen_volltext') order by 1`
      ).map((s) => s.name);
    expect(await statistics()).toEqual(
      expect.arrayContaining(["suchtexte.text", "suchtexte.vektor", "inhalte.text", "notizen.text"]),
    );
    const state = async (last: { seq: string; seal: string } | null) => ({
      mails: await sql`select dokument_id, betreff, text from mails order by betreff`,
      seals: await sql`select s.id, s.format, s.digest, d.body from seals s join seal_documents d on d.seal_id = s.id
                        where ${last?.seal ?? null}::bigint is null or s.id <= ${last?.seal ?? null} order by s.id`,
      log: await sql`select seq, row_hash from audit_log
                      where ${last?.seq ?? null}::bigint is null or seq <= ${last?.seq ?? null} order by seq`,
      // Eine umgeschriebene Tabelle bekommt eine neue Datei
      files: await sql`select relname, relfilenode from pg_class
                        where relname in ('mails', 'audit_log', 'seals', 'seal_documents', 'suchtexte',
                                          'suchtexte_vektor', 'inhalte', 'notizen') order by relname`,
    });
    const before = await state(null);
    // Ein Backup von vor der Migration prüft auch die neue Version (Test-Restore)
    expect(await problems()).toEqual([]);

    await migrieren(target);

    expect(await state({ seq: before.log.at(-1)!.seq, seal: before.seals.at(-1)!.id })).toEqual(before);
    expect(await sql`select 1 from mail_texts`).toHaveLength(0);
    expect(await problems()).toEqual([]);
    // Über Texte führt Postgres keine Statistik mehr, auch keine alte; nur suchtexte.text behält sie vor PostgreSQL 18
    const [server] = await sql`select current_setting('server_version_num')::int >= 180000 as clears`;
    const texts = (await statistics()).filter((s) => /text$|vektor$/.test(s));
    expect(texts).toEqual(server!.clears ? [] : ["suchtexte.text"]);

    const added = await addMail(5, "Neugeheim");
    const formats = await sql`select m.betreff, s.format, d.body like '%Neugeheim%' as readable
      from mails m join seals s on s.row_id = m.id and s.table_name = 'mails' join seal_documents d on d.seal_id = s.id order by 1`;
    expect(formats.map((f) => [f.betreff, f.format, f.readable])).toEqual([
      ["M1", 0, false],
      ["M2", 1, false],
      ["M3", 2, false],
      ["M4", 2, false],
      ["M5", 3, false],
    ]);
    // Eine Stelle liefert den Text alter und neuer Mails, nicht den gelöschter
    expect((await bodies()).map((b) => b.text)).toEqual([
      "Zeilensiegel",
      "Dokumentsiegel",
      "Kopiensiegel",
      "Neugeheim",
    ]);

    await remove(row);
    await remove(added);
    expect((await bodies()).map((b) => b.text)).toEqual(["Dokumentsiegel", "Kopiensiegel"]);
    expect(await tablesContaining(sql, "Neugeheim")).toEqual([]);
    // Die Grenze aus docs/fristen.md: Wo der Text einer alten Mail bleibt, steht er auch in der Statistik
    const kept = ["audit_log", "mails", "seal_documents"];
    const statistic = ["pg_stats: audit_log.new_value", "pg_stats: mails.text", "pg_stats: seal_documents.body"];
    expect(await tablesContaining(sql, "Altgeheim")).toEqual([...kept, ...statistic]);
    expect(await problems()).toEqual([]);
  });

  it("meldet, wenn jemand eine Mail aus dem Bestand als neue ausgibt, um ihren Text zu entfernen", async () => {
    await bypassTriggers(
      sql,
      (tx) => tx`update mails set text = null, text_sha256 = ${"0".repeat(64)} where betreff = 'M3'`,
    );
    expect((await problems()).map((p) => `${p.art}: ${p.befund}`).sort()).toEqual([
      "abgleich: Tabellen weichen vom Dokument ab",
      "siegel: Spalte mails.text_sha256 geändert, die das Siegel nicht abdeckt",
      "siegel: Text der Mail fehlt ohne bestätigte Löschung",
    ]);
  });
});
