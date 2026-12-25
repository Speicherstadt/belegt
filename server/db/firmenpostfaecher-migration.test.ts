import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONEN, migrieren } from "./migrieren.ts";

describe.skipIf(!testDatenbankUrl)("Migration der Firmenpostfächer", () => {
  const url = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_firma`;
  const ziel = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let ordner: string;

  async function admin(f: (sql: postgres.Sql) => Promise<unknown>) {
    const sql = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    try {
      await f(sql);
    } finally {
      await sql.end();
    }
  }
  beforeAll(async () => {
    await admin(async (sql) => {
      await sql`drop database if exists ${sql(name)} with (force)`;
      await sql`create database ${sql(name)}`;
    });
    // Stand vor dieser Migration: dieselben Dateien, das Journal ohne sie und alles danach
    ordner = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, ordner, { recursive: true });
    const datei = join(ordner, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(datei, "utf8"));
    const bis = journal.entries.findIndex((e: { tag: string }) => e.tag.endsWith("_firmenpostfaecher"));
    await writeFile(datei, JSON.stringify({ ...journal, entries: journal.entries.slice(0, bis) }));
  });
  afterAll(async () => {
    await admin((sql) => sql`drop database if exists ${sql(name)} with (force)`);
    await rm(ordner, { recursive: true, force: true });
  });

  it("lässt vorhandene Quellen unverändert und verlangt weiter ein Geheimnis oder ein Firmenpostfach", async () => {
    await migrieren(ziel, ordner);
    const sql = postgres(ziel, { max: 1, onnotice: () => {} });
    const alsTest = <T>(f: (tx: postgres.TransactionSql) => Promise<T>) =>
      sql.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test', true)`;
        return f(tx);
      });
    try {
      for (const [art, oauth] of [
        ["imap", null],
        ["jmap", null],
        ["imap", "google"],
        ["imap", "microsoft"],
      ] as const)
        await alsTest(
          (tx) => tx`insert into quellen (name, host, benutzer, ciphertext, art, oauth, letzte_uid)
                     values (${`${art} ${oauth}`}, 'h', 'b', ${Buffer.from("x")}, ${art}, ${oauth}, 5)`,
        );
      const vorher = await sql`select * from quellen order by name`;
      const kette = await sql`select * from belegt_integrity_problems(100)`;
      await migrieren(ziel);
      expect([...(await sql`select * from quellen order by name`)]).toEqual(
        vorher.map((q) => ({
          ...q,
          firmenpostfach_id: null,
          alle_ordner: false,
          abruf_unfertig: false,
          vollabgleich_am: null,
        })),
      );
      expect([...(await sql`select * from belegt_integrity_problems(100)`)]).toEqual([...kette]);

      // Ohne Geheimnis und ohne Firmenpostfach nur deaktiviert
      const ohne = (aktiv: boolean) => alsTest((tx) => tx`update quellen set ciphertext = null, aktiv = ${aktiv}`);
      await expect(ohne(true)).rejects.toThrow(/quellen_geheimnis/);
      await ohne(false);

      await alsTest(async (tx) => {
        const [z] = await tx`insert into firmenzugaenge (anbieter, mandant, client_id, ciphertext)
                             values ('microsoft', 'm', 'c', ${Buffer.from("geheimcipher")}) returning id`;
        await tx`insert into firmenpostfaecher (zugang_id, externe_id, adresse, name, gesehen)
                 values (${z!.id}, 'kennung-x', 'adresse-x', 'name-x', true)`;
      });
      const audit = await sql`select * from audit_log where table_name like 'firmen%'`;
      expect(audit).toHaveLength(2);
      expect(JSON.stringify(audit)).not.toMatch(/ciphertext|67656865696d|kennung-x|adresse-x|name-x/);
    } finally {
      await sql.end();
    }
  });
});
