import type postgres from "postgres";

/**
 * Tabellen aller Schemas, in denen ein Wort irgendwo steht: in Text, JSON, Volltext (Anfang des Worts) oder Bytes; dazu
 * als „pg_stats: Tabelle.Spalte“, wo es in der Statistik des Planers steht
 */
export async function tablesContaining(sql: postgres.Sql, word: string): Promise<string[]> {
  const tables = await sql<{ schema: string; name: string }[]>`
    select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p', 'm') and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') order by 1, 2`;
  const hex = Buffer.from(word).toString("hex");
  const found: string[] = [];
  for (const t of tables) {
    const [hit] = await sql`select 1 from ${sql(t.schema)}.${sql(t.name)} x
      where x::text ilike ${`%${word}%`} or x::text ilike ${`%${hex}%`} limit 1`;
    if (hit) found.push(t.name);
  }
  const statistics = await sql<{ name: string }[]>`select tablename || '.' || attname as name from pg_stats
    where concat_ws(' ', most_common_vals::text, histogram_bounds::text, most_common_elems::text)
          ilike any (${[`%${word}%`, `%${hex}%`]}) and schemaname not in ('pg_catalog', 'information_schema') order by 1`;
  return [...found, ...statistics.map((s) => `pg_stats: ${s.name}`)];
}

/** Was work aufnimmt, steht danach wie vor drizzle/0075_mail_texts.sql: mit dem Text in der versiegelten Zeile in mails */
export async function asLegacyMail<T>(sql: postgres.Sql, work: () => Promise<T>): Promise<T> {
  await sql`alter table mails disable trigger mails_text_separate`;
  try {
    return await work();
  } finally {
    await sql`alter table mails enable trigger mails_text_separate`;
  }
}

/** Ein Eingriff an allen Triggern vorbei; braucht einen Superuser */
export const bypassTriggers = (sql: postgres.Sql, work: (tx: postgres.TransactionSql) => Promise<unknown>) =>
  sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await work(tx);
  });
