import type postgres from "postgres";

/*
 * Getrennte Datenbankrollen (docs/absicherung.md#getrennte-datenbankrollen): Server, Worker und SMTP-Journal melden sich
 * mit einer App-Rolle an, die die Tabellen nicht besitzt. Nur der Migrationsschritt nutzt die Eigentümerverbindung
 * (MIGRATION_DATABASE_URL) und vergibt danach die Rechte neu. So kann die App weder Trigger abschalten noch Tabellen
 * ändern oder leeren; was sie schreiben darf, prüfen weiterhin die Trigger.
 */

type SqlReader = postgres.Sql | postgres.TransactionSql;

const REPLICATION_SETTING =
  "Der Replikationsmodus dieser Sitzung ist replica: Sperr-, Siegel- und Audit-Trigger laufen nicht (Vorgabe der Rolle oder Datenbank korrigieren).";

export interface DatabaseIdentity {
  rolle: string;
  anmeldung: string;
  datenbank: string;
  replikation: string;
}

/** Wirksame Rechte einer Tabelle für die angemeldete Rolle */
export interface TablePermissions {
  tabelle: string;
  select: boolean;
  insert: boolean;
  update: boolean;
  delete: boolean;
  truncate: boolean;
  trigger: boolean;
}

/** Was die Anmeldung über Lesen und Schreiben hinaus darf; die Oberfläche übersetzt die Codes */
export const ACCESS_PROBLEM_MESSAGES = {
  rollenwechsel: "Die Sitzung nutzt einen Rollenwechsel statt einer eigenen Anmeldung.",
  replika: REPLICATION_SETTING,
  admin: "Die Anmeldung oder eine erreichbare Rolle hat administrative Rechte (etwa SUPERUSER).",
  eigentuemer: "Die Anmeldung ist Eigentümer der Datenbank oder ihrer Tabellen.",
  anlegen: "Die Anmeldung kann Objekte in der Datenbank anlegen.",
  temporaer: "Die Anmeldung kann temporäre Tabellen anlegen und damit Namen in Triggerfunktionen überdecken.",
  replikation: "Die Anmeldung kann den Replikationsmodus und damit die Trigger abschalten.",
  dateien: "Die Anmeldung hat Zugriff auf Dateien oder Programme des Datenbankservers.",
  leeren: "Die Anmeldung kann Tabellen leeren (TRUNCATE) oder Trigger anlegen.",
  vorgaben:
    "Für die Anmeldung sind Vorgaben per ALTER ROLE … SET hinterlegt (etwa search_path); der Migrationsschritt setzt sie zurück.",
  schreiben:
    "Die Anmeldung darf Tabellen schreiben, die sie nur lesen oder ergänzen soll (etwa über pg_write_all_data oder ein Recht für PUBLIC).",
} as const;

export type AccessProblem = keyof typeof ACCESS_PROBLEM_MESSAGES;

/** Die Befunde als Text für Log, Fehlermeldungen und Verfahrensdokumentation */
export const problemText = (problems: AccessProblem[]) => problems.map((p) => ACCESS_PROBLEM_MESSAGES[p]).join(" ");

export interface DatabaseAccess {
  rolle: string;
  anmeldung: string;
  /** Keine Rechte über Lesen und Schreiben hinaus: getrennte Rollen sind wirksam */
  eingeschraenkt: boolean;
  probleme: AccessProblem[];
  tabellen: TablePermissions[];
}

/** Eine echte Anmeldung statt SET ROLE: RESET ROLE darf keinen Eigentümerzugang öffnen */
async function readIdentity(sql: SqlReader): Promise<DatabaseIdentity> {
  const [z] = await sql<DatabaseIdentity[]>`select current_user as rolle, session_user as anmeldung,
    current_database() as datenbank, current_setting('session_replication_role') as replikation`;
  return z!;
}

/**
 * Alle Rollen, die die Anmeldung per SET erreicht, und was sie zusammen dürfen. Attribute wie SUPERUSER gelten nur für
 * die Sitzungsrolle, Eigentum und Rechte auch über Vererbung.
 * https://www.postgresql.org/docs/16/functions-info.html#FUNCTIONS-INFO-ACCESS-TABLE
 * https://www.postgresql.org/docs/16/role-membership.html
 * https://www.postgresql.org/docs/16/runtime-config-client.html#GUC-SESSION-REPLICATION-ROLE (nur Superuser oder mit
 * ausdrücklichem Recht auf den Parameter)
 * Eigentümer kommen aus pg_shdepend, nicht aus einer Liste von Objekttypen
 * (https://www.postgresql.org/docs/16/catalog-pg-shdepend.html), ohne Large Objects: Die darf jede Rolle anlegen
 * (lo_create), und ein eigenes gibt keine Macht über Tabellen; sonst verhinderte die App ihren nächsten Start.
 */
async function readAccessForIdentity(sql: SqlReader, identity: DatabaseIdentity): Promise<DatabaseAccess> {
  const [r] = await sql<
    {
      admin: boolean;
      eigentuemer: boolean;
      anlegen: boolean;
      temporaer: boolean;
      replikation: boolean;
      dateien: boolean;
      vorgaben: boolean;
    }[]
  >`with erreichbar as (
      select r.* from pg_roles r join pg_roles a on a.rolname = ${identity.anmeldung}
       where pg_has_role(a.oid, r.oid, 'SET')
    ), eigentuemer as (
      select datdba as oid from pg_database where datname = current_database()
      union select refobjid from pg_shdepend where refclassid = 'pg_authid'::regclass and deptype = 'o'
        and dbid = (select oid from pg_database where datname = current_database())
        and classid <> 'pg_largeobject'::regclass
    ) select
      exists(select 1 from erreichbar where rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
        or exists(select 1 from erreichbar r cross join pg_auth_members m
                   where m.admin_option and pg_has_role(r.oid, m.member, 'USAGE')) as admin,
      exists(select 1 from erreichbar r cross join eigentuemer e where pg_has_role(r.oid, e.oid, 'USAGE')) as eigentuemer,
      exists(select 1 from erreichbar r where has_database_privilege(r.oid, current_database(), 'CREATE'))
        or exists(select 1 from erreichbar r cross join pg_namespace s where has_schema_privilege(r.oid, s.oid, 'CREATE')) as anlegen,
      exists(select 1 from erreichbar r where has_database_privilege(r.oid, current_database(), 'TEMP')) as temporaer,
      exists(select 1 from erreichbar r
              where has_parameter_privilege(r.oid, 'session_replication_role', 'SET,ALTER SYSTEM')) as replikation,
      exists(select 1 from erreichbar r cross join pg_roles f
              where f.rolname in ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program')
                and pg_has_role(r.oid, f.oid, 'USAGE')) as dateien,
      exists(select 1 from pg_db_role_setting s join pg_roles a on a.oid = s.setrole
              where a.rolname = ${identity.anmeldung}
                and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))) as vorgaben`;
  // Über alle per SET erreichbaren Rollen: pg_write_all_data oder ein Recht für PUBLIC zählen mit
  const tables = await sql<TablePermissions[]>`
    with erreichbar as (
      select r.oid from pg_roles r join pg_roles a on a.rolname = ${identity.anmeldung} where pg_has_role(a.oid, r.oid, 'SET')
    ) select c.relname as tabelle,
           bool_or(has_table_privilege(r.oid, c.oid, 'SELECT')) as select, bool_or(has_table_privilege(r.oid, c.oid, 'INSERT')) as insert,
           bool_or(has_table_privilege(r.oid, c.oid, 'UPDATE')) as update, bool_or(has_table_privilege(r.oid, c.oid, 'DELETE')) as delete,
           bool_or(has_table_privilege(r.oid, c.oid, 'TRUNCATE')) as truncate, bool_or(has_table_privilege(r.oid, c.oid, 'TRIGGER')) as trigger
      from pg_class c cross join erreichbar r
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
     group by c.relname
     order by c.relname`;
  const expected = new Map((await loadTablePermissions(sql)).map((t) => [t.tabelle, t.rechte]));
  const problems: AccessProblem[] = [];
  if (identity.rolle !== identity.anmeldung) problems.push("rollenwechsel");
  if (identity.replikation === "replica") problems.push("replika");
  if (r!.admin) problems.push("admin");
  else if (r!.eigentuemer) problems.push("eigentuemer");
  else {
    if (r!.anlegen) problems.push("anlegen");
    if (r!.temporaer) problems.push("temporaer");
    if (r!.replikation) problems.push("replikation");
    if (r!.dateien) problems.push("dateien");
    if (r!.vorgaben) problems.push("vorgaben");
    if (tables.some((t) => t.truncate || t.trigger)) problems.push("leeren");
    const excessivePrivileges = (t: TablePermissions) =>
      (["insert", "update", "delete"] as const).some((r) => t[r] && !expected.get(t.tabelle)?.includes(r));
    if (tables.some(excessivePrivileges)) problems.push("schreiben");
  }
  return {
    rolle: identity.rolle,
    anmeldung: identity.anmeldung,
    eingeschraenkt: problems.length === 0,
    probleme: problems,
    tabellen: tables,
  };
}

/** Die wirksamen Rechte der eigenen Anmeldung; keine Verbindungsadresse */
export async function readDatabaseAccess(sql: SqlReader): Promise<DatabaseAccess> {
  return readAccessForIdentity(sql, await readIdentity(sql));
}

/** Für Log und Oberfläche: Warnung, wenn die App mit mehr Rechten läuft als nötig, sonst null */
export function databaseAccessWarning(z: DatabaseAccess): string | null {
  if (z.eingeschraenkt) return null;
  return `Warnung: Die Datenbankanmeldung ${z.anmeldung} hat mehr Rechte als nötig (${problemText(z.probleme)}) Getrennte Rollen einrichten: docs/absicherung.md, „Getrennte Datenbankrollen“.`;
}

/**
 * Prüft vor der ersten Migration, dass App und Migration zwei verschiedene echte Anmeldungen an derselben Datenbank
 * sind. Dieselbe Datenbank belegt die Sperre, die die Migration schon hält: pg_locks darf jede Rolle lesen
 * (https://www.postgresql.org/docs/16/view-pg-locks.html).
 */
export async function validateAppLogin(
  owner: postgres.Sql,
  app: postgres.Sql,
  lockId: number,
): Promise<DatabaseIdentity> {
  const migration = await readIdentity(owner);
  const a = await readIdentity(app);
  if (a.rolle !== a.anmeldung || a.anmeldung === migration.anmeldung)
    throw new Error("DATABASE_URL und MIGRATION_DATABASE_URL müssen verschiedene Datenbankanmeldungen sein.");
  // Eine Vorgabe der Rolle wirkt auch ohne das Recht, den Parameter selbst zu setzen
  if (a.replikation === "replica") throw new Error(REPLICATION_SETTING);
  const [pid] = await owner<{ pid: number }[]>`select pg_backend_pid() as pid`;
  const [lockCheck] = await app<{ gleich: boolean }[]>`select exists(select 1 from pg_locks
    where locktype = 'advisory' and pid = ${pid!.pid} and granted and objsubid = 1
      and classid = (${lockId}::bigint >> 32)::oid and objid = (${lockId}::bigint & 4294967295)::oid
      and database = (select oid from pg_database where datname = current_database())) as gleich`;
  if (a.datenbank !== migration.datenbank || !lockCheck!.gleich)
    throw new Error("DATABASE_URL und MIGRATION_DATABASE_URL müssen auf dieselbe Datenbank zeigen.");
  return a;
}

/**
 * Tabellen, die die App nur liest: Den Stand der Sicherung trägt der Backup-Container mit dem Eigentümerzugang ein.
 * Audit-Log, Kopf der Kette, Siegel, ihre Dokumente und Inhalte schreiben nur die Trigger, deren Funktionen mit den
 * Rechten des Eigentümers laufen; Formate meldet nur eine Migration an (drizzle/0060_siegel_dokumente.sql).
 * Den Text der Mails schreiben und löschen ebenso nur Trigger (drizzle/0075_mail_texts.sql).
 */
export const READ_ONLY_TABLES = [
  "backup_status",
  "audit_log",
  "audit_chain",
  "seals",
  "seal_formats",
  "seal_documents",
  "seal_contents",
  "mail_texts",
];

/** Funktionen des GoBD-Kerns, mit denen nur die Migration Tabellen und Formate anmeldet */
const MIGRATION_ONLY_FUNCTIONS = [
  "belegt_seal_table",
  "belegt_audit_table",
  "belegt_seal_format",
  "belegt_seal_triggers",
];

/**
 * Einstellungen in genau einer Zeile, die die App ändert, aber nie löscht: Ohne die Zeile fiele etwa die Pflicht zum
 * zweiten Faktor still weg (server/access/two-factor.ts)
 */
export const TABLES_WITHOUT_DELETE = [
  "anmeldung_einstellungen",
  "benachrichtigung_einstellungen",
  "zugriffsprotokoll_einstellungen",
  "versionspruefung_einstellungen",
];

/**
 * Rechte je Tabelle aus ihren Triggern: Wer per belegt_append_only nur ergänzt werden darf (versiegelte Tabellen ohne
 * Festschreibungsspalte, Freigaben, Postfach-Aktionen …), bekommt kein UPDATE oder DELETE. TRUNCATE, TRIGGER und
 * REFERENCES gibt es nie.
 * tgtype: Bit 8 DELETE, Bit 16 UPDATE (src/include/catalog/pg_trigger.h).
 */
async function loadTablePermissions(tx: SqlReader): Promise<{ tabelle: string; rechte: string[] }[]> {
  const rows = await tx<{ tabelle: string; ohne_update: boolean; ohne_delete: boolean }[]>`
    select c.relname as tabelle,
           coalesce(bool_or(p.proname = 'belegt_append_only' and t.tgtype & 16 <> 0), false) as ohne_update,
           coalesce(bool_or(p.proname = 'belegt_append_only' and t.tgtype & 8 <> 0), false) as ohne_delete
      from pg_class c
      left join pg_trigger t on t.tgrelid = c.oid and not t.tgisinternal
      left join pg_proc p on p.oid = t.tgfoid
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
     group by c.relname
     order by c.relname`;
  return rows.map((z) => {
    if (READ_ONLY_TABLES.includes(z.tabelle)) return { tabelle: z.tabelle, rechte: ["select"] };
    const withoutDelete = z.ohne_delete || TABLES_WITHOUT_DELETE.includes(z.tabelle);
    return {
      tabelle: z.tabelle,
      rechte: ["select", "insert", ...(z.ohne_update ? [] : ["update"]), ...(withoutDelete ? [] : ["delete"])],
    };
  });
}

/**
 * Nach jeder Migration unter ihrer Sperre, idempotent: erst alles entziehen, dann genau das Nötige vergeben. Rollen und
 * Passwörter verwaltet der Betreiber. TEMP und CREATE für PUBLIC entfallen, weil eine temporäre Tabelle oder eine
 * eigene Funktion unqualifizierte Namen in Triggerfunktionen überdecken könnte
 * (https://www.postgresql.org/docs/16/ddl-schemas.html#DDL-SCHEMAS-PATH).
 */
export async function grantAppPermissions(owner: postgres.Sql, app: DatabaseIdentity): Promise<DatabaseAccess> {
  return owner.begin(async (tx) => {
    const role = tx(app.anmeldung);
    await resetRoleSettings(tx, app);
    await tx`revoke create on schema public from public`;
    await tx`revoke temporary on database ${tx(app.datenbank)} from public`;
    await tx`grant connect on database ${tx(app.datenbank)} to ${role}`;
    await tx`grant usage on schema public to ${role}`;
    await tx`revoke all on all tables in schema public from ${role}`;
    for (const t of await loadTablePermissions(tx))
      await tx.unsafe(`grant ${t.rechte.join(", ")} on table public.${quote(t.tabelle)} to ${quote(app.anmeldung)}`);
    await tx`revoke all on all sequences in schema public from ${role}`;
    await tx`grant usage on all sequences in schema public to ${role}`;
    // Nummern für Audit-Log und Siegel zieht nur der Trigger; sonst könnte die App Lücken in die Nummerierung reißen
    const sequenceRevocations = await tx<{ befehl: string }[]>`
      select format('revoke all on sequence %s from %I', c.oid::regclass, ${app.anmeldung}::text) as befehl
        from pg_class c join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i')
       where c.relkind = 'S' and c.relnamespace = 'public'::regnamespace
         and d.refobjid in (select t.oid from pg_class t where t.relnamespace = 'public'::regnamespace and t.relname = any(${READ_ONLY_TABLES}))`;
    for (const s of sequenceRevocations) await tx.unsafe(s.befehl);
    // Den Stand der Migrationen prüft der Server beim Start (migrations.ts), ohne die übrigen Spalten
    await tx`grant usage on schema drizzle to ${role}`;
    await tx`grant select (created_at) on drizzle.__drizzle_migrations to ${role}`;
    // Tabellen und Formate anmelden darf nur die Migration; ohnehin scheiterte es am fehlenden Eigentum. Die
    // Trigger-Funktionen mit den Rechten des Eigentümers (SECURITY DEFINER) bekommt die App nicht: An einer eigenen
    // Tabelle schriebe sie damit Audit-Log und Siegel. Die Signaturen liest der Katalog, sie ändern sich mit dem Kern.
    const restrictedFunctions = await tx<{ funktion: string }[]>`
      select p.oid::regprocedure::text as funktion from pg_proc p
       where p.pronamespace = 'public'::regnamespace and pg_has_role(current_user, p.proowner, 'USAGE')
         and (p.prosecdef or p.proname = any(${MIGRATION_ONLY_FUNCTIONS}))`;
    await tx`revoke execute on all functions in schema public from ${role}`;
    for (const g of restrictedFunctions) await tx.unsafe(`revoke execute on function ${g.funktion} from public`);
    // Ein Eigentümer ohne Superuser gibt nur seine eigenen Funktionen frei
    const functionGrants = await tx<{ befehl: string }[]>`
      select format('grant execute on function %s to %I', p.oid::regprocedure, ${app.anmeldung}::text) as befehl
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace and pg_has_role(current_user, p.proowner, 'USAGE')
         and not p.prosecdef and p.proname <> all(${MIGRATION_ONLY_FUNCTIONS})`;
    for (const f of functionGrants) await tx.unsafe(f.befehl);
    const access = await readAccessForIdentity(tx, app);
    if (!access.eingeschraenkt)
      throw new Error(`Die App-Anmeldung ist nicht eingeschränkt: ${problemText(access.probleme)}`);
    return access;
  });
}

/**
 * Vorgaben der App-Rolle per ALTER ROLE … SET (pg_db_role_setting) wirken bei jeder Anmeldung: ein Suchpfad ohne public,
 * nur lesende Transaktionen oder eine andere Isolationsstufe legen Belegt lahm. Die App kann sie für sich selbst setzen;
 * der Migrationsschritt nimmt sie zurück und nennt die Namen, nie die Werte. session_replication_role bricht schon vorher
 * ab (validateAppLogin), weil nur ein Superuser sie setzen kann.
 * https://www.postgresql.org/docs/16/catalog-pg-db-role-setting.html
 */
async function resetRoleSettings(tx: postgres.TransactionSql, app: DatabaseIdentity): Promise<void> {
  const roleSettings = await tx<{ alle: boolean; namen: string[] }[]>`
    select s.setdatabase = 0 as alle, array(select split_part(c, '=', 1) from unnest(s.setconfig) c) as namen
      from pg_db_role_setting s join pg_roles a on a.oid = s.setrole
     where a.rolname = ${app.anmeldung}
       and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))`;
  for (const v of roleSettings) {
    if (v.alle) await tx`alter role ${tx(app.anmeldung)} reset all`;
    else await tx`alter role ${tx(app.anmeldung)} in database ${tx(app.datenbank)} reset all`;
    console.warn(`Vorgaben der App-Anmeldung ${app.anmeldung} zurückgesetzt: ${v.namen.join(", ")}`);
  }
}

/** Bezeichner in doppelten Anführungszeichen, wie quote_ident */
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
