import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONS_DIR, migrateAndGrantPermissions, runMigrations } from "./migrations.ts";

/*
 * Rechte der App-Rolle nach dem Upgrade eines Bestands auf Siegel über Dokumente (drizzle/0060_siegel_dokumente.sql):
 * Vorher bekam die App EXECUTE an allen Funktionen, auch an den Trigger-Funktionen mit SECURITY DEFINER, und bis
 * GoBD-Kern 0.3 Schreibrechte an Audit-Log, Siegeln und ihren Nummern. Davon darf nach dem Migrationsschritt nichts
 * hängen bleiben. Eigentümer ist hier eine Rolle ohne Superuser, wie bei einer eigenen Postgres-Installation.
 */
describe.skipIf(!testDatenbankUrl)("Rechte der App nach der Umstellung auf Siegel über Dokumente", () => {
  const baseUrl = new URL(testDatenbankUrl!);
  const name = `${decodeURIComponent(baseUrl.pathname.slice(1))}_rechte`;
  const app = `belegt_upgrade_app_${process.pid}`;
  const owner = `belegt_upgrade_eig_${process.pid}`;
  const connectionUrl = (role: string) =>
    Object.assign(new URL(baseUrl), { pathname: `/${name}`, username: role, password: "upgrade-test" }).toString();
  let folder: string;
  let asApp: postgres.Sql;

  async function superuser<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    const a = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    try {
      return await f(a);
    } finally {
      await a.end();
    }
  }

  beforeAll(async () => {
    await superuser(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      for (const r of [app, owner]) await a.unsafe(`drop role if exists "${r}"`);
      await a.unsafe(`create role "${owner}" login password 'upgrade-test' nosuperuser`);
      await a.unsafe(
        `create role "${app}" login password 'upgrade-test' nosuperuser nocreatedb nocreaterole noinherit`,
      );
      await a.unsafe(`create database "${name}" owner "${owner}"`);
    });
    // Stand vor 0060: das Journal ohne sie und alles danach
    folder = await mkdtemp(join(tmpdir(), "belegt-rechte-"));
    await cp(MIGRATIONS_DIR, folder, { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta", "_journal.json"), "utf8"));
    const lastMigration = journal.entries.findIndex((e: { tag: string }) => e.tag === "0060_siegel_dokumente");
    await writeFile(
      join(folder, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, lastMigration) }),
    );
    await runMigrations(connectionUrl(owner), folder);
    // Was ältere Stände der App gaben, als Obermenge
    const e = postgres(connectionUrl(owner), { max: 1, onnotice: () => {} });
    try {
      await e.unsafe(`grant execute on all functions in schema public to "${app}";
        grant usage on all sequences in schema public to "${app}";
        grant select, insert on audit_log, seals, sealed_tables to "${app}";
        grant select, update on audit_chain to "${app}"`);
    } finally {
      await e.end();
    }
    await migrateAndGrantPermissions(connectionUrl(owner), connectionUrl(app));
    asApp = postgres(connectionUrl(app), { max: 1, onnotice: () => {} });
  }, 60_000);

  afterAll(async () => {
    await asApp?.end();
    await superuser(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      for (const r of [app, owner]) await a.unsafe(`drop role if exists "${r}"`);
    });
    await rm(folder, { recursive: true, force: true });
  });

  it("behält keine Rechte an Trigger-Funktionen, Funktionen der Migration, Nummern oder Tabellen der Kette", async () => {
    const [r] = await asApp`select
      array(select p.oid::regprocedure::text from pg_proc p
             where p.pronamespace = 'public'::regnamespace and has_function_privilege(p.oid, 'EXECUTE')
               and (p.prosecdef or p.proname in ('belegt_seal_table', 'belegt_audit_table', 'belegt_seal_format', 'belegt_seal_triggers'))
             order by 1) as funktionen,
      array(select c.relname::text from pg_class c
             where c.relkind = 'S' and c.relnamespace = 'public'::regnamespace and has_sequence_privilege(c.oid, 'USAGE')
               and c.relname in ('audit_log_id_seq', 'seals_id_seq')) as sequenzen,
      array(select c.relname::text from pg_class c
             where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
               and c.relname in ('audit_log', 'audit_chain', 'seals', 'seal_formats', 'seal_documents', 'seal_contents')
               and (has_table_privilege(c.oid, 'INSERT') or has_table_privilege(c.oid, 'UPDATE') or has_table_privilege(c.oid, 'DELETE'))
             order by 1) as tabellen`;
    expect(r).toEqual({ funktionen: [], sequenzen: [], tabellen: [] });
  });

  it.each([
    [
      "ein Siegel erfinden",
      "insert into seals (table_name, row_id, digest, format) values ('einstellungen', gen_random_uuid(), 'x', 1)",
    ],
    ["einen Inhalt erfinden", "insert into seal_contents (content) values ('x')"],
    ["ein Format anmelden", "select belegt_seal_format('dokumente')"],
    [
      "Trigger der Siegel an eine Tabelle hängen",
      "select belegt_seal_triggers('einstellungen', 'einstellungen', null)",
    ],
    ["eine Nummer der Siegel ziehen", "select nextval('seals_id_seq')"],
    ["den Kopf der Kette ändern", "update audit_chain set seq = seq"],
  ])("verbietet der App nach dem Upgrade: %s", async (_was, befehl) => {
    await expect(asApp.unsafe(befehl)).rejects.toThrow(/permission denied/);
  });
});
