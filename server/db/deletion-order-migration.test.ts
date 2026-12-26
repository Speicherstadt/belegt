import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONEN, migrieren } from "./migrieren.ts";

/*
 * Update eines gefüllten Archivs auf drizzle/0073_loeschung_reihenfolge.sql: Keine Zeile, kein Siegel und kein Eintrag
 * im Audit-Log ändert sich, und danach gelten die neuen Regeln auch für die alten Dokumente.
 */
describe.skipIf(!testDatenbankUrl)("Migration der Reihenfolge beim Löschen", () => {
  const url = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_reihenfolge`;
  const target = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let folder: string;
  let sql: postgres.Sql;

  async function admin(work: (sql: postgres.Sql) => Promise<unknown>) {
    const a = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    try {
      await work(a);
    } finally {
      await a.end();
    }
  }
  const asTest = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      return work(tx);
    });
  const TABLES = [
    "dokumente",
    "einordnungen",
    "verlaengerungen",
    "sperren",
    "loeschungen",
    "notizen",
    "seals",
    "audit_log",
  ];
  /** Ohne die Einträge, mit denen spätere Migrationen ein neues Siegelformat anmelden; die Kette darüber prüft der Test eigens */
  const content = async () =>
    Object.fromEntries(
      await Promise.all(
        TABLES.map(async (table) => [
          table,
          [
            ...(await sql`select to_jsonb(x)::text as z from ${sql(table)} x
                       where to_jsonb(x) ->> 'table_name' is distinct from 'seal_formats' order by 1`),
          ],
        ]),
      ),
    );

  beforeAll(async () => {
    await admin(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    // Stand vor dieser Migration: dieselben Dateien, das Journal ohne sie und alles danach
    folder = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, folder, { recursive: true });
    const file = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(file, "utf8"));
    const end = journal.entries.findIndex((e: { tag: string }) => e.tag === "0073_loeschung_reihenfolge");
    await writeFile(file, JSON.stringify({ ...journal, entries: journal.entries.slice(0, end) }));
    await migrieren(target, folder);
    sql = postgres(target, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql?.end();
    await admin((a) => a`drop database if exists ${a(name)} with (force)`);
    await rm(folder, { recursive: true, force: true });
  });

  it("ändert am Bestand nichts und lässt danach die neueste Einordnung gelten", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++)
      ids.push(
        await asTest(async (tx) => {
          const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
            values (${String(i).padStart(64, "0")}, 1, 'application/pdf', ${`d${i}.pdf`}, 'upload') returning id`;
          await tx`insert into einordnungen (dokument_id, art, entstanden, frist_bis)
            values (${d!.id}, 'beleg', '2012-05-05', '2020-12-31')`;
          return d!.id as string;
        }),
      );
    await asTest(async (tx) => {
      await tx`insert into sperren (grund, von, bis) values ('Prüfung', '2015-01-01', '2015-12-31')`;
      await tx`insert into verlaengerungen (dokument_id, unbefristet) values (${ids[1]!}, true)`;
      await tx`insert into notizen (dokument_id, text, erstellt_von) values (${ids[2]!}, 'Rückfrage', 'test')`;
      await tx`insert into loeschungen (dokument_id, beantragt_von) values (${ids[3]!}, 'a'), (${ids[4]!}, 'a')`;
      await tx`update loeschungen set bestaetigt_von = 'b', bestaetigt_am = now() where dokument_id = ${ids[3]!}`;
    });
    const before = await content();

    await migrieren(target);

    expect(await content()).toEqual(before);
    expect(await sql`select * from belegt_integrity_problems()`).toEqual([]);
    // Zwei Einordnungen einer Transaktion: Es gilt die spätere, gleich welchen Zeitpunkt sie mitbringen
    const [last] = await asTest(async (tx) => {
      await tx`insert into einordnungen (dokument_id, art, entstanden, erstellt_am) values (${ids[4]!}, 'frei', '2012-05-05', '2999-01-01')`;
      await tx`insert into einordnungen (dokument_id, art, entstanden, frist_bis, erstellt_am)
        values (${ids[4]!}, 'beleg', '2026-05-05', '2034-12-31', '1970-01-01')`;
      return tx`select art from einordnungen where dokument_id = ${ids[4]!} order by erstellt_am desc, id desc limit 1`;
    });
    expect(last).toEqual({ art: "beleg" });
    await expect(
      asTest(
        (tx) => tx`update loeschungen set bestaetigt_von = 'b', bestaetigt_am = now() where dokument_id = ${ids[4]!}`,
      ),
    ).rejects.toThrow(/Frist läuft noch/);
    await expect(
      asTest(
        (tx) => tx`insert into einordnungen (dokument_id, art, entstanden) values (${ids[3]!}, 'frei', '2012-05-05')`,
      ),
    ).rejects.toThrow(/gelöscht/);
    expect(await sql`select * from belegt_integrity_problems()`).toEqual([]);
  });
});
