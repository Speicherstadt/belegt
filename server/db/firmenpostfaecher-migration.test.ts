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
          mail_angekommen: true,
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

  it("lässt einen Bestand mit Postfächern aus Microsoft 365 vor Google Workspace unverändert", async () => {
    const vorGoogle = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    const bestand = Object.assign(new URL(url), { pathname: `/${name}_google` }).toString();
    await admin((sql) => sql`drop database if exists ${sql(`${name}_google`)} with (force)`);
    await admin((sql) => sql`create database ${sql(`${name}_google`)}`);
    const sql = postgres(bestand, { max: 1, onnotice: () => {} });
    try {
      await cp(MIGRATIONEN, vorGoogle, { recursive: true });
      const datei = join(vorGoogle, "meta", "_journal.json");
      const journal = JSON.parse(await readFile(datei, "utf8"));
      const bis = journal.entries.findIndex((e: { tag: string }) => e.tag.endsWith("_firmenpostfaecher_google"));
      await writeFile(datei, JSON.stringify({ ...journal, entries: journal.entries.slice(0, bis) }));
      await migrieren(bestand, vorGoogle);
      await sql.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test', true)`;
        const [z] = await tx`insert into firmenzugaenge (anbieter, mandant, client_id, ciphertext)
                             values ('microsoft', 'm', 'c', ${Buffer.from("x")}) returning id`;
        const [p] = await tx`insert into firmenpostfaecher (zugang_id, externe_id, adresse, name, gesehen)
                             values (${z!.id}, 'k', 'a@b.example', 'A', true) returning id`;
        const [q] = await tx`insert into quellen (name, host, benutzer, art, oauth, firmenpostfach_id, alle_ordner)
                             values ('A', 'h', 'a@b.example', 'imap', 'microsoft', ${p!.id}, true) returning id`;
        await tx`insert into quellen_ordner (quelle_id, ordner, ausgenommen, uid_validity, letzte_uid)
                 values (${q!.id}, 'INBOX', false, 7, 42)`;
        await tx`insert into quellen (name, host, benutzer, ciphertext, aktion, letzte_uid, uid_validity)
                 values ('B', 'h', 'b', ${Buffer.from("x")}, 'gelesen', 5, 3)`;
      });
      const lesen = async () => [
        [...(await sql`select * from quellen order by name`)],
        [...(await sql`select * from quellen_ordner`)],
        [...(await sql`select * from belegt_integrity_problems(100)`)],
        [...(await sql`select * from audit_log order by seq`)],
      ];
      const [quellen, ordnerVorher, kette, log] = await lesen();
      await migrieren(bestand);
      const [quellenDanach, ordnerDanach, ketteDanach, logDanach] = await lesen();
      // Spätere Migrationen melden höchstens neue Siegelformate an
      expect(logDanach!.slice(log!.length).filter((a) => a.table_name !== "seal_formats")).toEqual([]);
      expect([quellenDanach, ordnerDanach, ketteDanach, logDanach!.slice(0, log!.length)]).toEqual([
        quellen!.map((q) => ({ ...q, abruf_unfertig: false, vollabgleich_am: null, mail_angekommen: true })),
        ordnerVorher,
        kette,
        log,
      ]);
    } finally {
      await sql.end();
      await admin((x) => x`drop database if exists ${x(`${name}_google`)} with (force)`);
      await rm(vorGoogle, { recursive: true, force: true });
    }
  });
});
