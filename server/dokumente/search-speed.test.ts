import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import type { Datenbank } from "../db/client.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { anzahl, listen } from "./dokumente.ts";

/*
 * Suche mit eingeschränkter Sicht in einem großen Archiv: 50.000 Dokumente, 15.000 davon Mails mit je einem Anhang, zehn
 * Tags, einer davon ausgeschlossen. Verglich Postgres jedes Dokument mit allen Treffern, dauerte eine Liste bis zu einer
 * Minute; jetzt sind es Bruchteile einer Sekunde. Die Grenze ist weit, damit langsame Rechner nicht rot werden.
 */
const LIMIT_MS = 5_000;

describe.skipIf(!testDatenbankUrl)("Suche in einem großen Archiv", { timeout: 90_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let db: Datenbank;
  let tags: string[];

  beforeAll(async () => {
    t = await testApp();
    db = drizzle(t.sql) as unknown as Datenbank;
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const id = (n: string) => tx.unsafe(`('00000000-0000-4000-8000-' || lpad(to_hex(${n}), 12, '0'))::uuid`);
      await tx`insert into dokumente (id, sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
      select ${id("i")}, lpad(to_hex(i), 64, '0'), 1, 'application/pdf', 'd' || i, 'mail', now() - i * interval '1 minute' from generate_series(1, 50000) i`;
      await tx`insert into archivnummern (dokument_id) select id from dokumente order by id`;
      await tx`insert into mails (dokument_id, verweise, von, an, kopie, betreff, text)
      select ${id("i")}, '{}', 'p' || (i % 50) || '@example.org', '{}', '{}', 'B' || i, 'Text' from generate_series(1, 15000) i`;
      await tx`insert into mail_anhaenge (mail_dokument_id, anhang_dokument_id, eingebettet)
      select ${id("i")}, ${id("i + 15000")}, false from generate_series(1, 15000) i`;
      await tx`insert into einordnungen (dokument_id, art, entstanden, titel)
      select ${id("i")}, 'frei', '2026-01-01', 'Titel ' || i from generate_series(1, 40000) i`;
      await tx`insert into tags (id, name) select gen_random_uuid(), 'T' || i from generate_series(1, 10) i`;
      await tx`insert into dokument_tags (dokument_id, tag_id)
      select ${id("i")}, tg.id from generate_series(1, 50000) i join (select id, row_number() over (order by name) n from tags) tg on tg.n = (i % 15000) % 10 + 1`;
      await tx`insert into suchtexte (dokument_id, text)
      select ${id("i")}, 'd' || i || ' überall' || case when i % 3 = 0 then ' oft' else '' end || case when i % 5000 = 1 then ' selten' else '' end || repeat(' füllwort' || i % 900, 40) from generate_series(1, 50000) i`;
    });
    await t.sql`vacuum analyze`;
    tags = (await t.sql`select id from tags order by name`).map((r) => r.id as string);
    await t.sql`set statement_timeout = ${t.sql.unsafe(String(LIMIT_MS))}`;
  }, 180_000);
  afterAll(() => t?.aufraeumen());

  const scope = (part: (tags: string[]) => Partial<Scope>) => ({
    nutzerId: "x",
    bereich: { tags: [], dokumenttypen: [], korrespondenten: [], ohneTags: [], ohneOrdnung: false, ...part(tags) },
  });

  it.each([
    ["ein Tag ausgeschlossen", (g: string[]) => ({ ohneTags: [g[9]!] })],
    ["nur drei Tags", (g: string[]) => ({ tags: g.slice(0, 3) })],
    [
      "drei Tags, eines ausgeschlossen, eine Mailadresse",
      (g: string[]) => ({ tags: g.slice(0, 3), ohneTags: [g[9]!], mailadressen: ["p1@example.org"] }),
    ],
  ])("zeigt Liste und Zahl zügig: %s", async (_name, part) => {
    const sicht = scope(part);
    for (const suche of ["überall", "oft", "selten", "überall -oft"]) {
      const abfrage = { suche, heute: "2026-12-24", sicht, notizen: true };
      const start = performance.now();
      const page = await listen(db, { ...abfrage, limit: 25, sortierung: "treffer" });
      const total = await anzahl(db, abfrage);
      expect(performance.now() - start, suche).toBeLessThan(LIMIT_MS);
      expect(page).toHaveLength(Math.min(25, total));
      expect(total, suche).toBeGreaterThan(0);
    }
  });
});
