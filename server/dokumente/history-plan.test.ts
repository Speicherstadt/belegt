import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Datenbank } from "../db/client.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import type { Sicht } from "../zugang/sicht.ts";
import { verlauf } from "./dokumente.ts";

/*
 * Der Verlauf steht auf jeder Dokumentseite, das Audit-Log eines großen Archivs hat Hunderttausende Einträge. Der Test
 * liest den Plan der Abfrage, statt die Zeit zu messen.
 */
describe.skipIf(!testDatenbankUrl)("Verlauf in einem großen Audit-Log", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let db: Datenbank;
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  beforeAll(async () => {
    t = await testApp();
    db = drizzle(t.sql) as unknown as Datenbank;
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const id = (n: string) => tx.unsafe(`('00000000-0000-4000-8000-' || lpad(to_hex(${n}), 12, '0'))`);
      const entry = tx`insert into audit_log (seq, table_name, row_id, action, new_value, prev_hash, row_hash)`;
      const rows = tx`'', '' from generate_series(1, 10000) i`;
      await tx`${entry} select 100000 + i, 'dokumente', ${id("i")}, 'INSERT', '{}', ${rows}`;
      await tx`${entry} select 200000 + i, 'dokument_tags', null, 'INSERT',
        jsonb_build_object('dokument_id', ${id("i")}), ${rows}`;
      await tx`${entry} select 300000 + i, 'seals', i::text, 'INSERT',
        jsonb_build_object('row_id', ${id("i")}), ${rows}`;
    });
    await t.sql`analyze`;
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  it.each<[string, Sicht | undefined]>([
    ["den Inhaber", undefined],
    ["den Prüfer", { zeitraum: { von: "2020-01-01", bis: "2030-12-31" } }],
  ])("liest für %s nur die Einträge des Dokuments", async (_name, sicht) => {
    const queries: SQL[] = [];
    const recording = {
      execute: (query: SQL) => {
        queries.push(query);
        return db.execute(query);
      },
      transaction: (run: (tx: unknown) => unknown) => run(recording),
    };
    const { ereignisse } = await verlauf(recording as unknown as Datenbank, uuid(7), { sicht });
    expect(ereignisse.map((e) => e.tabelle)).toEqual(["dokumente", "dokument_tags", "seals"]);
    const plans = await Promise.all(
      queries
        .filter((query) => JSON.stringify(query.queryChunks).includes("audit_log"))
        .map((query) => db.execute<{ "QUERY PLAN": string }>(sql`explain (analyze, costs off, timing off) ${query}`)),
    );
    expect(plans).toHaveLength(1);
    const scans = plans
      .flatMap((plan) => [...plan].map((row) => row["QUERY PLAN"]))
      .filter((line) => /Scan.* on audit_log/.test(line));
    const read = scans.map((line) => Number(/rows=(\d+)/.exec(line)?.[1] ?? 0));
    expect(Math.max(...read), scans.join("\n")).toBeLessThan(10);
    expect(scans.join("\n")).not.toContain("Seq Scan");
  });
});
