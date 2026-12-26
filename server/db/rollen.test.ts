import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbank, testDatenbankUrl } from "../test-db.ts";
import { datenbankVorbereiten, migrierenMitRechten } from "./migrieren.ts";
import { zugriffLesen, zugriffWarnung } from "./rollen.ts";

/*
 * Getrennte Datenbankrollen gegen Postgres: Die App-Rolle legt der Test selbst an (eigener Name je Prozess) und entfernt
 * sie am Ende. Alles, was die Unveränderbarkeit an den Triggern vorbei aufheben könnte, muss als App-Rolle scheitern.
 */
describe.skipIf(!testDatenbankUrl)("Getrennte Datenbankrollen (Postgres)", () => {
  const appRolle = `belegt_rollentest_${process.pid}`;
  const passwort = "rollen-test-passwort";
  let admin: postgres.Sql;
  let app: postgres.Sql;
  let appUrl: string;

  beforeAll(async () => {
    admin = await testDatenbank();
    await admin`drop role if exists ${admin(appRolle)}`.catch(() => {});
    await admin.unsafe(
      `create role "${appRolle}" login password '${passwort}' nosuperuser nocreatedb nocreaterole noinherit`,
    );
    const u = new URL(testDatenbankUrl!);
    u.username = appRolle;
    u.password = passwort;
    appUrl = u.toString();
    await migrierenMitRechten(testDatenbankUrl!, appUrl);
    app = postgres(appUrl, { max: 1, onnotice: () => {} });
  }, 60_000);

  afterAll(async () => {
    await app?.end();
    if (!admin) return;
    await admin`drop owned by ${admin(appRolle)}`;
    await admin.end();
    // Die Rolle hat Rechte nur in dieser Datenbank; die Verbindung zur Datenbank des Workers ist zu
    const u = new URL(testDatenbankUrl!);
    u.pathname = "/postgres";
    const p = postgres(u.toString(), { max: 1, onnotice: () => {} });
    await p.unsafe(`drop role if exists "${appRolle}"`);
    await p.end();
  });

  /** Führt sql als App-Rolle in einer Transaktion aus, die immer zurückgerollt wird, und gibt den Fehler zurück */
  async function alsApp(befehl: string): Promise<string | null> {
    try {
      await app.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test:rollen', true)`;
        await tx.unsafe(befehl);
        throw new Error("__zurueck__");
      });
    } catch (err) {
      const meldung = err instanceof Error ? err.message : String(err);
      return meldung === "__zurueck__" ? null : meldung;
    }
    return null;
  }

  const sha = "a".repeat(64);
  const dokumentAnlegen = `insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
    values ('${sha}', 1, 'application/pdf', 'rolle.pdf', 'upload')`;

  it("meldet die App-Anmeldung als eingeschränkt, ohne Warnung", async () => {
    const z = await zugriffLesen(app);
    expect(z).toMatchObject({ rolle: appRolle, anmeldung: appRolle, eingeschraenkt: true, probleme: [] });
    expect(zugriffWarnung(z)).toBeNull();
  });

  it.each([
    ["einen Trigger abschalten", "alter table dokumente disable trigger dokumente_append_only"],
    ["alle Trigger abschalten", "alter table audit_log disable trigger all"],
    ["einen Trigger entfernen", "drop trigger seals_append_only on seals"],
    ["den Replikationsmodus setzen", "set session_replication_role = replica"],
    ["den Replikationsmodus lokal setzen", "set local session_replication_role = replica"],
    ["eine versiegelte Zeile ändern", "update dokumente set dateiname = 'geaendert'"],
    ["eine versiegelte Zeile löschen", "delete from dokumente"],
    ["die Empfänger einer Zustellung ändern", "update mail_zustellungen set umschlag_an = '{a@example.org}'"],
    ["eine Zustellung löschen", "delete from mail_zustellungen"],
    ["die Zustellungen leeren", "truncate mail_zustellungen"],
    // Schreiben und Löschen nur durch Trigger mit den Rechten des Eigentümers
    ["den Text einer Mail ändern", "update mail_texts set text = 'anders'"],
    ["den Text einer Mail löschen", "delete from mail_texts"],
    ["einen Text zu einer Mail erfinden", "insert into mail_texts select * from mail_texts where false"],
    ["die Texte der Mails leeren", "truncate mail_texts"],
    ["das Audit-Log ändern", "update audit_log set actor = 'jemand'"],
    ["das Audit-Log leeren", "truncate audit_log"],
    ["Siegel löschen", "delete from seals"],
    ["eine Tabelle leeren", "truncate einstellungen"],
    ["den Kopf der Kette zurücksetzen", "update audit_chain set seq = 0"],
    // Die Kette beweist nur Reihenfolge und Vollständigkeit; ein erfundener Eintrag wäre ein gültiges Glied
    [
      "einen Eintrag im Audit-Log erfinden",
      "insert into audit_log (actor, table_name, row_id, action, old_value) values ('user:inhaber', 'dokumente', 'x', 'DELETE', '{}')",
    ],
    [
      "ein Siegel erfinden",
      "insert into seals (table_name, row_id, digest, format) values ('einstellungen', gen_random_uuid(), 'x', 1)",
    ],
    // Dokumente, Inhalte und Formate der Siegel schreibt nur der Siegel-Trigger mit den Rechten des Eigentümers
    ["ein Dokument zu einem Siegel erfinden", "insert into seal_documents select * from seal_documents where false"],
    ["einen Inhalt zu einem Siegel erfinden", "insert into seal_contents (content) values ('x')"],
    ["ein Format erfinden", "insert into seal_formats select * from seal_formats where false"],
    ["ein neues Format anmelden", "select belegt_seal_format('dokumente')"],
    ["eine Tabelle über die Funktion anmelden", "select belegt_seal_table('einstellungen')"],
    ["eine Tabelle anlegen", "create table fremd (x int)"],
    ["eine temporäre Tabelle anlegen", "create temp table audit_log (x int)"],
    ["eine Spalte ändern", "alter table dokumente add column x int"],
    [
      "eine Funktion ersetzen",
      "create or replace function belegt_append_only() returns trigger language plpgsql as 'begin return new; end'",
    ],
    ["die Migrationen ändern", "delete from drizzle.__drizzle_migrations"],
    ["den Stand der Sicherung fälschen", "insert into backup_status (art, ok) values ('backup', true)"],
    ["die Rolle wechseln", "set role postgres"],
    ["die Pflicht zum zweiten Faktor löschen", "delete from anmeldung_einstellungen"],
    ["die Einstellungen der Benachrichtigungen löschen", "delete from benachrichtigung_einstellungen"],
    ["die Einstellung des Zugriffsprotokolls löschen", "delete from zugriffsprotokoll_einstellungen"],
    ["die Einstellung der Versionsprüfung löschen", "delete from versionspruefung_einstellungen"],
    ["einen Eintrag im Zugriffsprotokoll ändern", "update zugriffe set art = 'original'"],
    ["eine gesendete Benachrichtigung ändern", "update benachrichtigungen set ok = true"],
  ])("verbietet der App-Rolle: %s", async (_was, befehl) => {
    expect(await alsApp(befehl)).not.toBeNull();
  });

  it("gibt der App-Rolle weder Funktionen der Migration noch die Trigger-Funktionen mit Rechten des Eigentümers", async () => {
    // Eine Trigger-Funktion mit SECURITY DEFINER an einer eigenen Tabelle schriebe mit den Rechten des Eigentümers
    const [r] = await app<{ funktionen: string[]; sequenzen: string[] }[]>`select
      array(select p.oid::regprocedure::text from pg_proc p
             where p.pronamespace = 'public'::regnamespace and has_function_privilege(p.oid, 'EXECUTE')
               and (p.prosecdef or p.proname in ('belegt_seal_table', 'belegt_audit_table', 'belegt_seal_format', 'belegt_seal_triggers'))
             order by 1) as funktionen,
      array(select c.relname::text from pg_class c
             where c.relkind = 'S' and c.relnamespace = 'public'::regnamespace and has_sequence_privilege(c.oid, 'USAGE')
               and c.relname in ('audit_log_id_seq', 'seals_id_seq')) as sequenzen`;
    expect(r).toEqual({ funktionen: [], sequenzen: [] });
  });

  it("erlaubt der App-Rolle, eine Zustellung zu einer Mail zu ergänzen", async () => {
    expect(
      await alsApp(`${dokumentAnlegen};
        insert into mail_zustellungen (dokument_id, umschlag_von, umschlag_an)
          select id, 'a@example.org', '{b@example.org}' from dokumente where sha256 = '${sha}'`),
    ).toBeNull();
  });

  it("trennt den Text einer Mail auch bei der App-Rolle ab und löscht ihn mit ihrer Löschung", async () => {
    const mail = `(select id from dokumente where sha256 = '${sha}')`;
    expect(
      await alsApp(`${dokumentAnlegen};
        insert into mails (dokument_id, verweise, an, betreff, text) values (${mail}, '{}', '{}', 'S', 'Geheim');
        set constraints all immediate; set constraints all deferred;
        do $$ begin
          if (select text from mail_texts) is distinct from 'Geheim' then raise exception 'Text fehlt'; end if;
          if exists (select 1 from audit_log where new_value::text like '%Geheim%') then raise exception 'im Audit-Log'; end if;
          if exists (select 1 from belegt_mail_text_problems()) then raise exception 'Befund'; end if;
        end $$;
        insert into einordnungen (dokument_id, art, entstanden) values (${mail}, 'frei', '2026-01-01');
        insert into loeschungen (dokument_id, beantragt_von, bestaetigt_von, bestaetigt_am) values (${mail}, 'a', 'a', now());
        do $$ begin
          if exists (select 1 from mail_texts) then raise exception 'Text noch da'; end if;
          if exists (select 1 from suchtexte where text like '%Geheim%') then raise exception 'in der Suche'; end if;
          if exists (select 1 from belegt_mail_text_problems()) then raise exception 'Befund nach Löschung'; end if;
        end $$`),
    ).toBeNull();
  });

  it("erlaubt der App-Rolle, Dokumente aufzunehmen; Siegel und Kette entstehen dabei", async () => {
    expect(
      await alsApp(`${dokumentAnlegen}; set constraints all immediate;
        do $$ begin
          if not exists (select 1 from seals where table_name = 'dokumente') then raise exception 'kein Siegel'; end if;
          if exists (select 1 from belegt_integrity_problems(1)) then raise exception 'Kette beschädigt'; end if;
        end $$`),
    ).toBeNull();
  });

  it("erlaubt der App-Rolle, ungesperrte Tabellen zu ändern und zu löschen", async () => {
    expect(await alsApp("update einstellungen set firma = firma")).toBeNull();
    expect(await alsApp("delete from webhook_zustellungen")).toBeNull();
    expect(await alsApp("select count(*) from audit_log")).toBeNull();
  });

  it("zeigt die wirksamen Rechte je Tabellenart", async () => {
    const { tabellen } = await zugriffLesen(app);
    const t = (name: string) => tabellen.find((x) => x.tabelle === name);
    const nurErgaenzen = { select: true, insert: true, update: false, delete: false, truncate: false, trigger: false };
    const nurLesen = { select: true, insert: false, update: false, delete: false };
    expect(t("audit_log")).toMatchObject(nurLesen);
    expect(t("seals")).toMatchObject(nurLesen);
    expect(t("dokumente")).toMatchObject(nurErgaenzen);
    expect(t("freigaben")).toMatchObject(nurErgaenzen);
    expect(t("audit_chain")).toMatchObject(nurLesen);
    for (const name of ["seal_formats", "seal_documents", "seal_contents", "mail_texts"])
      expect(t(name)).toMatchObject(nurLesen);
    expect(t("sealed_tables")).toBeUndefined();
    expect(t("backup_status")).toMatchObject(nurLesen);
    // Festschreibung über eine Spalte: ändern, solange nicht festgeschrieben, prüft der Trigger
    expect(t("loeschungen")).toMatchObject({ select: true, insert: true, update: true, delete: true });
    expect(t("einstellungen")).toMatchObject({ select: true, insert: true, update: true, delete: true });
    // Zweiter Faktor: Better Auth legt an, ändert (Fehlversuche, Zähler) und löscht; die Pflicht nur ändern
    const alles = { select: true, insert: true, update: true, delete: true };
    expect(t("two_factor")).toMatchObject(alles);
    expect(t("quellen_imap_fehlende")).toMatchObject(alles);
    expect(t("passkey")).toMatchObject(alles);
    expect(t("anmeldung_einstellungen")).toMatchObject({ select: true, insert: true, update: true, delete: false });
    // Benachrichtigungen: Einstellungen nur ändern, das Protokoll nur ergänzen
    expect(t("benachrichtigung_einstellungen")).toMatchObject({
      select: true,
      insert: true,
      update: true,
      delete: false,
    });
    expect(t("benachrichtigungen")).toMatchObject(nurErgaenzen);
    // Läufe der Prüfung von Kette, Kopf und Siegeln: nur ergänzen
    expect(t("kettenpruefungen")).toMatchObject(nurErgaenzen);
    expect(tabellen.every((x) => !x.truncate && !x.trigger)).toBe(true);
  });

  it("vergibt die Rechte idempotent: ein zweiter Lauf ändert nichts", async () => {
    const vorher = await admin`select table_name, privilege_type from information_schema.role_table_grants
      where grantee = ${appRolle} order by 1, 2`;
    await migrierenMitRechten(testDatenbankUrl!, appUrl);
    const nachher = await admin`select table_name, privilege_type from information_schema.role_table_grants
      where grantee = ${appRolle} order by 1, 2`;
    expect(nachher).toEqual(vorher);
    expect(vorher.length).toBeGreaterThan(0);
  });

  it("nimmt der App-Rolle zu viel vergebene Rechte beim nächsten Lauf wieder", async () => {
    await admin.unsafe(`grant update, delete, truncate on audit_log, dokumente to "${appRolle}"`);
    await migrierenMitRechten(testDatenbankUrl!, appUrl);
    expect(await alsApp("truncate audit_log")).not.toBeNull();
    const { tabellen } = await zugriffLesen(app);
    expect(tabellen.find((x) => x.tabelle === "dokumente")).toMatchObject({ update: false, delete: false });
  });

  it("startet ohne MIGRATION_DATABASE_URL mit eingeschränkter Anmeldung, wenn alle Migrationen angewendet sind", async () => {
    const z = await datenbankVorbereiten({ appUrl });
    expect(z.eingeschraenkt).toBe(true);
  });

  it("startet nicht, wenn eine Migration fehlt und nur die App-Anmeldung da ist", async () => {
    const ordner = mkdtempSync(join(tmpdir(), "belegt-rollen-"));
    mkdirSync(join(ordner, "meta"));
    writeFileSync(
      join(ordner, "meta", "_journal.json"),
      JSON.stringify({ entries: [{ idx: 0, version: "7", when: 9_000_000_000_000, tag: "9999_zukunft" }] }),
    );
    await expect(datenbankVorbereiten({ appUrl }, ordner)).rejects.toThrow(/MIGRATION_DATABASE_URL/);
  });

  it("startet mit keiner Anmeldung auf einer Datenbank, die eine neuere Version schon umgestellt hat", async () => {
    const ordner = mkdtempSync(join(tmpdir(), "belegt-rollen-"));
    mkdirSync(join(ordner, "meta"));
    writeFileSync(
      join(ordner, "meta", "_journal.json"),
      JSON.stringify({ entries: [{ idx: 0, version: "7", when: 1, tag: "0000_alt" }] }),
    );
    for (const zugang of [{ appUrl }, { appUrl: testDatenbankUrl! }, { appUrl, migrationUrl: testDatenbankUrl! }])
      await expect(datenbankVorbereiten(zugang, ordner)).rejects.toThrow(/neueren Version/);
  });

  it("läuft mit nur der Eigentümer-Anmeldung weiter wie bisher, mit Warnung", async () => {
    const z = await datenbankVorbereiten({ appUrl: testDatenbankUrl! });
    expect(z.eingeschraenkt).toBe(false);
    expect(zugriffWarnung(z)).toMatch(/mehr Rechte als nötig/);
    expect(zugriffWarnung(z)).not.toContain(passwort);
  });

  it("lehnt dieselbe Anmeldung für App und Migration ab", async () => {
    await expect(migrierenMitRechten(testDatenbankUrl!, testDatenbankUrl!)).rejects.toThrow(/verschiedene/);
  });

  it("lehnt eine App-Rolle mit der Vorgabe session_replication_role = replica ab", async () => {
    await admin.unsafe(`alter role "${appRolle}" set session_replication_role = replica`);
    try {
      await expect(migrierenMitRechten(testDatenbankUrl!, appUrl)).rejects.toThrow(/replica/);
    } finally {
      await admin.unsafe(`alter role "${appRolle}" reset session_replication_role`);
    }
  });

  // pg_write_all_data gibt INSERT, UPDATE und DELETE auf jede Tabelle, auch auf backup_status und sealed_tables
  // (https://www.postgresql.org/docs/16/predefined-roles.html); geerbt oder per SET ROLE erreichbar
  it.each([
    ["geerbt", "with inherit true, set false"],
    ["per SET ROLE", "with inherit false, set true"],
  ])("lehnt eine App-Rolle mit pg_write_all_data (%s) ab", async (_wie, option) => {
    await admin.unsafe(`grant pg_write_all_data to "${appRolle}" ${option}`);
    try {
      await expect(migrierenMitRechten(testDatenbankUrl!, appUrl)).rejects.toThrow(/nicht eingeschränkt/);
    } finally {
      await admin.unsafe(`revoke pg_write_all_data from "${appRolle}"`);
    }
  });

  it("lehnt eine App-Rolle ab, die über PUBLIC den Stand der Sicherung schreiben darf", async () => {
    await admin.unsafe("grant insert on backup_status to public");
    try {
      await expect(migrierenMitRechten(testDatenbankUrl!, appUrl)).rejects.toThrow(/nicht eingeschränkt/);
    } finally {
      await admin.unsafe("revoke insert on backup_status from public");
    }
  });

  // lo_create darf jede Rolle; ein eigenes Large Object gibt keine Macht über Tabellen oder Trigger
  it("startet weiter, wenn die App-Rolle ein Large Object angelegt hat", async () => {
    const [lo] = await app<{ oid: number }[]>`select lo_create(0) as oid`;
    try {
      await expect(migrierenMitRechten(testDatenbankUrl!, appUrl)).resolves.toMatchObject({ eingeschraenkt: true });
    } finally {
      await admin`select lo_unlink(${lo!.oid})`;
    }
  });

  // Vorgaben per ALTER ROLE … SET wirken bei jeder Anmeldung, etwa ein Suchpfad ohne public oder nur lesende Transaktionen
  it("setzt Vorgaben der App-Rolle im Migrationsschritt zurück", async () => {
    const [z] = await admin<{ db: string }[]>`select current_database() as db`;
    await admin.unsafe(`alter role "${appRolle}" set search_path = pg_catalog`);
    await admin.unsafe(`alter role "${appRolle}" in database "${z!.db}" set default_transaction_read_only = on`);
    try {
      await expect(migrierenMitRechten(testDatenbankUrl!, appUrl)).resolves.toMatchObject({ eingeschraenkt: true });
      expect(
        await admin`select 1 from pg_db_role_setting where setrole = (select oid from pg_roles where rolname = ${appRolle})`,
      ).toEqual([]);
    } finally {
      await admin.unsafe(`alter role "${appRolle}" reset all`);
      await admin.unsafe(`alter role "${appRolle}" in database "${z!.db}" reset all`);
    }
  });

  it("warnt ohne Migrationsschritt vor Vorgaben der App-Rolle und startet trotzdem", async () => {
    await admin.unsafe(`alter role "${appRolle}" set statement_timeout = '1s'`);
    try {
      const z = await datenbankVorbereiten({ appUrl });
      expect(z).toMatchObject({ eingeschraenkt: false, probleme: ["vorgaben"] });
      expect(zugriffWarnung(z)).toMatch(/ALTER ROLE/);
    } finally {
      await admin.unsafe(`alter role "${appRolle}" reset all`);
    }
  });

  it("lehnt eine App-Rolle mit Rechten zum Anlegen von Rollen ab", async () => {
    await admin.unsafe(`alter role "${appRolle}" createrole`);
    try {
      await expect(migrierenMitRechten(testDatenbankUrl!, appUrl)).rejects.toThrow(/nicht eingeschränkt/);
    } finally {
      await admin.unsafe(`alter role "${appRolle}" nocreaterole`);
    }
  });
});
