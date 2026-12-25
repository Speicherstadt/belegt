import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import type { Datenbank } from "../db/client.ts";
import { listen } from "../dokumente/dokumente.ts";
import { tagsListen } from "../ordnung/ordnung.ts";
import { startCounts } from "../start/start.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { sichtbareIds } from "./sicht.ts";

/*
 * Eigene Mails in einem großen Archiv: 60.000 Dokumente, 40.000 davon Mails mit einem von drei gemeinsamen Logos
 * (mail_verweise), 40 Tags, einer davon ausgeschlossen. Ging die Sicht die Mails für jede Zeile durch, dauerte die Liste
 * der Tags Minuten; jetzt sind es Bruchteile einer Sekunde. Die Grenze ist weit, damit langsame Rechner nicht rot werden.
 */
const LIMIT_MS = 10_000;

describe.skipIf(!testDatenbankUrl)("Eigene Mails in einem großen Archiv", { timeout: 90_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let db: Datenbank;
  let tag: string;
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  beforeAll(async () => {
    t = await testApp();
    db = drizzle(t.sql) as unknown as Datenbank;
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const id = (n: string) => tx.unsafe(`('00000000-0000-4000-8000-' || lpad(to_hex(${n}), 12, '0'))::uuid`);
      await tx`insert into dokumente (id, sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
      select ${id("i")}, lpad(to_hex(i), 64, '0'), 1, 'message/rfc822', 'm' || i, 'mail', now() - i * interval '1 minute' from generate_series(1, 60000) i`;
      await tx`insert into archivnummern (dokument_id) select id from dokumente order by id`;
      await tx`insert into mails (dokument_id, verweise, von, an, kopie, betreff, text)
      select ${id("i")}, '{}', 'chef@example.org', array['p' || (i % 2000) || '@example.org'] || case when i % 4 = 0 then array['info@example.org'] else '{}' end, '{}', 'B' || i, 'Text' from generate_series(1, 40000) i`;
      await tx`insert into mail_anhaenge (mail_dokument_id, anhang_dokument_id, eingebettet)
      select ${id("i")}, ${id("i + 40000")}, false from generate_series(1, 19000) i`;
      await tx`insert into mail_verweise (mail_dokument_id, dokument_id, dateiname, eingebettet)
      select ${id("i")}, ${id("60000 - i % 3")}, 'logo.png', true from generate_series(1, 40000) i`;
      await tx`insert into tags (id, name) select gen_random_uuid(), 'T' || i from generate_series(1, 40) i`;
      await tx`insert into dokument_tags (dokument_id, tag_id) select d.id, tg.id from (select id, row_number() over (order by id) n from dokumente) d join (select id, row_number() over (order by name) n from tags) tg on tg.n = d.n % 40 + 1`;
    });
    await t.sql`analyze`;
    tag = (await t.sql`select id from tags order by name limit 1`)[0]!.id;
    await t.sql`set statement_timeout = ${t.sql.unsafe(String(LIMIT_MS))}`;
  }, 180_000);
  afterAll(() => t?.aufraeumen());

  it.each([
    ["eine Adresse", ["p1@example.org"]],
    ["eine Adresse in jeder vierten Mail", ["info@example.org"]],
    ["eine Adresse in jeder Mail", ["chef@example.org"]],
    ["fünfzig Adressen", Array.from({ length: 50 }, (_, i) => `p${i}@example.org`)],
  ])("zeigt Tags, Liste, Startseite und einzelne Dokumente zügig: %s", async (_name, mailadressen) => {
    const bereich: Scope = {
      tags: [],
      dokumenttypen: [],
      korrespondenten: [],
      ohneTags: [tag],
      ohneOrdnung: false,
      mailadressen,
      nurEigeneMails: true,
    };
    const sicht = { bereich, nutzerId: "x" };
    const user = { id: "x", role: "mitarbeiter" as const, sichtbereich: bereich };
    const steps: [string, () => Promise<unknown>][] = [
      ["Tags", () => tagsListen(db, sicht)],
      ["Liste", () => listen(db, { heute: "2026-12-24", sicht })],
      ["Startseite", () => startCounts(db, user, { today: "2026-12-24" })],
      // Eine Seite der Liste fragt für jedes Vorschaubild einzeln
      [
        "100 einzelne Dokumente",
        async () => {
          for (let i = 0; i < 100; i++) await sichtbareIds(db, [uuid(i * 600 + 1)], sicht);
        },
      ],
    ];
    for (const [name, run] of steps) {
      const start = performance.now();
      await run();
      expect(performance.now() - start, name).toBeLessThan(LIMIT_MS);
    }
  });

  it.each([
    ["Eingang ab einem Tag", { ordnung: { eingegangenVon: "2020-01-01" } }],
    ["Betreff einer Mail", { suche: "betreff:B1" }],
    ["letzte Seite", { versatz: 59_950 }],
  ])("zeigt einem Prüfer die Liste zügig: %s", async (_name, filter) => {
    const sicht = { zeitraum: { von: "2020-01-01", bis: "2099-12-31" } };
    expect(await listen(db, { heute: "2026-12-24", sicht, ...filter })).toHaveLength(50);
  });
});
