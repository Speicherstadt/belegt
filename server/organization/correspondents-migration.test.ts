import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONEN, migrieren } from "../db/migrieren.ts";
import { testDatenbankUrl } from "../test-db.ts";

describe.skipIf(!testDatenbankUrl)("Migration der Korrespondenten", () => {
  const url = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_korr`;
  const targetUrl = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let directory: string;

  async function admin<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    const sql = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    try {
      return await f(sql);
    } finally {
      await sql.end();
    }
  }

  beforeAll(async () => {
    await admin(async (sql) => {
      await sql`drop database if exists ${sql(name)} with (force)`;
      await sql`create database ${sql(name)}`;
    });
    // Stand vor dieser Migration: dieselben Dateien, das Journal ohne 0040 und alles danach
    directory = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, directory, { recursive: true });
    const journal = JSON.parse(await readFile(join(directory, "meta", "_journal.json"), "utf8"));
    const lastIndex = journal.entries.findIndex((e: { tag: string }) => e.tag === "0040_korrespondenten");
    await writeFile(
      join(directory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, lastIndex) }),
    );
  });
  afterAll(async () => {
    await admin((sql) => sql`drop database if exists ${sql(name)} with (force)`);
    await rm(directory, { recursive: true, force: true });
  });

  it("legt aus den Freitexten Korrespondenten an und ordnet sie zu, ohne versiegelte Zeilen zu ändern", async () => {
    await migrieren(targetUrl, directory);
    const sql = postgres(targetUrl, { max: 1, onnotice: () => {} });
    try {
      const createDocument = (fileName: string, ...classifications: (string | null)[]) =>
        sql.begin(async (tx) => {
          await tx`select set_config('belegt.actor', 'test', true)`;
          const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
                             values (${"b".repeat(64)}, 1, 'text/plain', ${fileName}, 'upload') returning id`;
          for (const [i, k] of classifications.entries())
            await tx`insert into einordnungen (dokument_id, art, entstanden, frist_bis, korrespondent, erstellt_am)
                     values (${d!.id}, 'frei', '2026-01-01', null, ${k}, now() + ${`${i} seconds`}::interval)`;
          return d!.id as string;
        });
      await createDocument("a", "Muster GmbH");
      const b = await createDocument("b", " muster gmbh ");
      // Maßgeblich ist die neueste Einordnung
      await createDocument("c", "Alt AG", "Telekom");
      const withoutCorrespondent = await createDocument("ohne", null);
      const blank = await createDocument("leer", "   ");
      const unclassified = await createDocument("offen");
      const deleted = await createDocument("weg", "Gelöscht AG");
      await sql.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test', true)`;
        await tx`insert into loeschungen (dokument_id, beantragt_von) values (${deleted}, 'nutzer:a')`;
        await tx`update loeschungen set bestaetigt_von = 'nutzer:b', bestaetigt_am = now() where dokument_id = ${deleted}`;
      });

      const previousClassifications = await sql`select * from einordnungen order by id`;
      const previousSeals = await sql`select * from seals order by table_name, row_id`;

      await migrieren(targetUrl);

      const correspondents = await sql`select name, abgleich from korrespondenten order by lower(name)`;
      expect(correspondents).toEqual([
        { name: "Muster GmbH", abgleich: "automatisch" },
        { name: "Telekom", abgleich: "automatisch" },
      ]);
      const assignments = await sql`select d.dateiname, k.name from dokument_korrespondenten dk
                                    join dokumente d on d.id = dk.dokument_id
                                    join korrespondenten k on k.id = dk.korrespondent_id order by d.dateiname`;
      expect(assignments).toEqual([
        { dateiname: "a", name: "Muster GmbH" },
        { dateiname: "b", name: "Muster GmbH" },
        { dateiname: "c", name: "Telekom" },
      ]);
      for (const id of [withoutCorrespondent, blank, unclassified, deleted])
        expect(await sql`select 1 from dokument_korrespondenten where dokument_id = ${id}`).toHaveLength(0);

      // Die versiegelten Einordnungen und ihre Siegel sind unverändert, die Kette ist intakt
      expect(await sql`select * from einordnungen order by id`).toEqual(previousClassifications);
      // Die Umstellung auf Dokumente (0060) ergänzt nur das Format: 0 für jedes alte Siegel
      const seals = await sql`select * from seals order by table_name, row_id`;
      expect(seals.map(({ format: _format, ...rest }) => rest)).toEqual(previousSeals);
      expect(seals.every((s) => s.format === 0)).toBe(true);
      expect(await sql`select * from belegt_integrity_problems(10)`).toEqual([]);
      const auditLog = await sql`select distinct actor, table_name from audit_log
                                   where table_name in ('korrespondenten', 'dokument_korrespondenten')`;
      expect(auditLog.map((p) => p.actor)).toEqual(["system:migration", "system:migration"]);
      // Die Suche findet den Namen aus der Liste
      const [s] = await sql`select text from suchtexte where dokument_id = ${b}`;
      expect(s!.text).toContain("Muster GmbH");
    } finally {
      await sql.end();
    }
  });
});
