import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Datenbank } from "../db/client.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { type Sicht, sichtBedingung, sichtbareIds } from "./sicht.ts";

/*
 * Ob ein Zugang ein einzelnes Dokument sieht, fragt jedes Vorschaubild. Der Weg „few“ sucht darum vom Dokument aus über
 * die Indizes; der Test liest den Plan, statt die Zeit zu messen.
 */
describe.skipIf(!testDatenbankUrl)("Rechenweg der Sicht", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let db: Datenbank;
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  beforeAll(async () => {
    t = await testApp();
    db = drizzle(t.sql) as unknown as Datenbank;
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const id = (n: string) => tx.unsafe(`('00000000-0000-4000-8000-' || lpad(to_hex(${n}), 12, '0'))::uuid`);
      await tx`insert into dokumente (id, sha256, groesse, mime_type, dateiname, quelle)
        select ${id("i")}, lpad(to_hex(i), 64, '0'), 1, 'text/plain', 'd' || i, 'mail' from generate_series(1, 20000) i`;
      await tx`insert into mail_verweise (mail_dokument_id, dokument_id, dateiname, eingebettet)
        select ${id("i")}, ${id("i + 10000")}, 'a' || i, false from generate_series(1, 10000) i`;
    });
    await t.sql`analyze`;
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  const scope = {
    tags: [],
    dokumenttypen: [],
    korrespondenten: [],
    ohneTags: [uuid(1)],
    ohneOrdnung: false,
    mailadressen: [],
    nurEigeneMails: false,
  };
  it("prüft eine große Auswahl der Sammelbearbeitung mit ausgeschlossenem Tag über die Indizes", async () => {
    const ids = Array.from({ length: 500 }, (_, i) => uuid(i * 20 + 1));
    const queries: SQL[] = [];
    const recording = {
      execute: (query: SQL) => {
        queries.push(query);
        return db.execute(query);
      },
    };
    const visible = await sichtbareIds(recording as unknown as Datenbank, ids, { nutzerId: "x", bereich: scope });
    expect(visible.size).toBe(500);
    const plan = await db.execute<{ "QUERY PLAN": string }>(sql`explain (costs off) ${queries[0]!}`);
    const scans = [...plan].map((r) => r["QUERY PLAN"].trim()).filter((line) => line.includes("Seq Scan"));
    expect(scans.filter((line) => /dokumente|mail_verweise/.test(line))).toEqual([]);
  });

  it.each<[string, Sicht]>([
    ["Mitarbeiter", { nutzerId: "x", bereich: scope }],
    ["Prüfer", { zeitraum: { von: "2020-01-01", bis: "2030-12-31" } }],
  ])("liest für %s keine große Tabelle ganz", async (_name, sicht) => {
    const plan = await db.execute<{ "QUERY PLAN": string }>(
      sql`explain (costs off) select d.id from dokumente d where d.id = ${uuid(7)} and ${sichtBedingung("d.id", sicht, "few")}`,
    );
    const scans = [...plan].map((r) => r["QUERY PLAN"].trim()).filter((line) => line.includes("Seq Scan"));
    expect(scans.filter((line) => /dokumente|mail_verweise/.test(line))).toEqual([]);
  });

  it("fragt für die Liste eines Prüfers die Anhänge je Mail, statt alle mit allen zu verbinden", async () => {
    const sicht = { zeitraum: { von: "2020-01-01", bis: "2030-12-31" } };
    const plan = await db.execute<{ "QUERY PLAN": string }>(
      sql`explain (costs off) select d.id from dokumente d where ${sichtBedingung("d.id", sicht)}`,
    );
    expect([...plan].map((r) => r["QUERY PLAN"].trim()).filter((line) => line.includes("Anti Join"))).toEqual([]);
  });
});
