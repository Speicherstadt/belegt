import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import type { Datenbank } from "../db/client.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { type Sicht, sichtbareIds } from "../zugang/sicht.ts";
import { korrespondentenListen } from "./korrespondenten.ts";
import { dokumenttypenListen, tagsListen } from "./ordnung.ts";

/* Die Zahlen an Tags, Dokumenttypen und Korrespondenten: je Eintrag die Dokumente, die der Zugang sieht */
describe.skipIf(!testDatenbankUrl)("Zahlen der Listen in jeder Sicht", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let db: Datenbank;
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  const deleted = uuid(7);

  beforeAll(async () => {
    t = await testApp();
    db = drizzle(t.sql) as unknown as Datenbank;
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const id = (n: string) => tx.unsafe(`('00000000-0000-4000-8000-' || lpad(to_hex(${n}), 12, '0'))::uuid`);
      await tx`insert into dokumente (id, sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
        select ${id("i")}, lpad(to_hex(i), 64, '0'), 1, 'text/plain', 'd' || i || case when i % 11 = 0 then '.pst' else '' end,
               'upload', date '2024-01-01' + i * 10 from generate_series(1, 60) i`;
      await tx`insert into mails (dokument_id, verweise, von, an, betreff, text)
        select ${id("i")}, '{}', 'p' || i % 3 || '@example.org', '{}', 'B', '' from generate_series(1, 30) i`;
      await tx`insert into mail_anhaenge (mail_dokument_id, anhang_dokument_id, eingebettet)
        select ${id("i")}, ${id("i + 25")}, false from generate_series(1, 30) i`;
      // Der fünfte Eintrag jeder Liste hat kein Dokument
      for (const list of ["tags", "dokumenttypen", "korrespondenten"])
        await tx`insert into ${tx(list)} (id, name) select ${id("i")}, 'E' || i from generate_series(1, 5) i`;
      await tx`insert into dokument_tags (dokument_id, tag_id) select ${id("i")}, ${id("i % 4 + 1")} from generate_series(1, 60) i`;
      await tx`insert into dokument_dokumenttypen (dokument_id, dokumenttyp_id) select ${id("i")}, ${id("i % 3 + 1")} from generate_series(1, 60) i`;
      await tx`insert into dokument_korrespondenten (dokument_id, korrespondent_id) select ${id("i")}, ${id("i % 4 + 1")} from generate_series(1, 50) i`;
      await tx`insert into loeschungen (dokument_id, beantragt_von, bestaetigt_von, bestaetigt_am) values (${deleted}, 'a', 'b', now())`;
    });
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  const scope = (s: Partial<Scope>): Sicht => ({
    nutzerId: "x",
    bereich: {
      tags: [],
      dokumenttypen: [],
      korrespondenten: [],
      ohneTags: [],
      ohneOrdnung: false,
      mailadressen: [],
      nurEigeneMails: false,
      ...s,
    },
  });
  it.each<[string, Sicht | undefined]>([
    ["ohne Einschränkung", undefined],
    ["leerer Sichtbereich", scope({})],
    ["zwei Tags", scope({ tags: [uuid(1), uuid(2)] })],
    ["ein ausgeschlossener Tag", scope({ ohneTags: [uuid(3)] })],
    ["ein Korrespondent und eine Mailadresse", scope({ korrespondenten: [uuid(1)], mailadressen: ["p1@example.org"] })],
    ["nur eigene Mails", scope({ mailadressen: ["p1@example.org"], nurEigeneMails: true })],
    ["Zeitraum", { zeitraum: { von: "2024-06-01", bis: "2025-03-31" } }],
  ])("%s", async (_name, sicht) => {
    const visible = await sichtbareIds(
      db,
      Array.from({ length: 60 }, (_, i) => uuid(i + 1)),
      sicht,
    );
    for (const [table, column, list] of [
      ["dokument_tags", "tag_id", await tagsListen(db, sicht)],
      ["dokument_dokumenttypen", "dokumenttyp_id", await dokumenttypenListen(db, sicht)],
      ["dokument_korrespondenten", "korrespondent_id", await korrespondentenListen(db, sicht)],
    ] as const) {
      const rows = await t.sql`select dokument_id, ${t.sql(column)} as entry from ${t.sql(table)}`;
      expect(list.length, table).toBeGreaterThan(0);
      for (const { id, anzahl } of list) {
        const expected = rows.filter(
          (r) =>
            r.entry === id &&
            visible.has(r.dokument_id) &&
            (table !== "dokument_korrespondenten" || r.dokument_id !== deleted),
        );
        expect(anzahl, `${table} ${id}`).toBe(expected.length);
      }
    }
  });
});
