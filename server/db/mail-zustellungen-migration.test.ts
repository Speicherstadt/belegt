import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { MIGRATIONEN, migrieren } from "./migrieren.ts";

/*
 * „Cc“ an der versiegelten Tabelle mails (drizzle/0063_mail_zustellungen.sql): Mails aus dem Bestand behalten Siegel und
 * Einträge, ihr Cc ist unbekannt (NULL), und wer es an den Triggern vorbei nachträgt, fällt der Prüfung auf.
 */
describe.skipIf(!testDatenbankUrl)("Migration: Cc und Zustellungen an Mails aus dem Bestand", () => {
  const url = new URL(testDatenbankUrl ?? "postgres://ohne/datenbank");
  const name = `${decodeURIComponent(url.pathname.slice(1))}_zustellungen`;
  const ziel = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let ordner: string;
  let sql: postgres.Sql;

  async function admin<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    // Über die Einstiegsdatenbank: Die des Workers gibt es erst, wenn eine andere Datei sie angelegt hat
    const a = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      return await f(a);
    } finally {
      await a.end();
    }
  }

  const mail = (n: number, kopie?: string[], text: string | null = "Text") =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
                           values (${String(n).repeat(64)}, 1, 'message/rfc822', ${`m${n}.eml`}, 'mail') returning id`;
      const wert = { dokument_id: d!.id, verweise: [], an: ["b@example.org"], betreff: `M${n}`, text };
      await tx`insert into mails ${tx(kopie ? { ...wert, kopie } : wert)}`;
      return d!.id as string;
    });
  const befunde = () => sql`select art, tabelle, befund from belegt_integrity_problems(100) order by 1, 2, 3`;

  /** Stand vor einer Migration: dieselben Dateien, das Journal ohne sie und alles danach */
  async function standVor(tag: string) {
    const journal = JSON.parse(await readFile(join(MIGRATIONEN, "meta", "_journal.json"), "utf8"));
    const bis = journal.entries.findIndex((e: { tag: string }) => e.tag === tag);
    expect(bis).toBeGreaterThan(0);
    await writeFile(
      join(ordner, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, bis) }),
    );
    await migrieren(ziel, ordner);
  }

  beforeAll(async () => {
    await admin(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    ordner = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, ordner, { recursive: true });
    sql = postgres(ziel, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql?.end();
    await admin((a) => a`drop database if exists ${a(name)} with (force)`);
    await rm(ordner, { recursive: true, force: true });
  });

  it("lässt Siegel und Kette alter Mails gültig und ihr Cc unbekannt", async () => {
    // Je eine Mail mit einem Siegel über die Zeile (Format 0) und über das Dokument (Format 1)
    await standVor("0060_siegel_dokumente");
    const zeile = await mail(1);
    await standVor("0063_mail_zustellungen");
    const dokument = await mail(2);
    const siegelVorher = await sql`select id, row_id, format, digest from seals order by id`;
    const ketteVorher = await sql`select seq, row_hash from audit_log order by seq`;
    expect(await befunde()).toEqual([]);

    await migrieren(ziel);

    expect(await befunde()).toEqual([]);
    expect(await sql`select dokument_id, kopie from mails order by betreff`).toEqual([
      { dokument_id: zeile, kopie: null },
      { dokument_id: dokument, kopie: null },
    ]);
    const letztes = siegelVorher.at(-1)!.id;
    expect(await sql`select id, row_id, format, digest from seals where id <= ${letztes} order by id`).toEqual(
      siegelVorher,
    );
    expect(await sql`select seq, row_hash from audit_log where seq <= ${ketteVorher.at(-1)!.seq} order by seq`).toEqual(
      ketteVorher,
    );

    // Eine neue Mail versiegelt ihr Cc, auch ein leeres („keine“)
    await mail(3, ["c@example.org"], null);
    await mail(4, [], null);
    const neu = await sql`select m.betreff, s.format, d.body::jsonb -> 'kopie' as kopie
                            from mails m join seals s on s.row_id::text = m.id::text and s.table_name = 'mails'
                            join seal_documents d on d.seal_id = s.id order by m.betreff`;
    expect(neu.map((z) => [z.betreff, z.format, z.kopie])).toEqual([
      ["M1", 0, null],
      ["M2", 1, null],
      ["M3", 2, ["c@example.org"]],
      ["M4", 2, []],
    ]);
    expect(await befunde()).toEqual([]);

    // Nachgetragen an den Triggern vorbei: Das alte Siegel deckt die Spalte nicht ab, die Prüfung meldet es trotzdem
    // (README des GoBD-Kerns, „Abgleich“)
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      // Seit 0075 lehnte Postgres schon die Änderung an einer Zeile mit Text ab
      await tx`alter table mails drop constraint mails_text_getrennt`;
      await tx`update mails set kopie = '{erfunden@example.org}' where dokument_id in (${zeile}, ${dokument})`;
    });
    const befund = expect.stringMatching(/kopie.* geändert, die das Siegel nicht abdeckt/);
    expect(await befunde()).toEqual([1, 2].map(() => ({ art: "siegel", tabelle: "mails", befund })));
  });

  it("lässt Zustellungen aus dem Bestand gültig, ihre Herkunft ist der Umschlag", async () => {
    await admin(async (a) => {
      await sql.end();
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    sql = postgres(ziel, { max: 1, onnotice: () => {} });
    await standVor("0064_journalberichte");
    const id = await mail(5, []);
    const deliver = (origin?: string) =>
      sql.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test', true)`;
        const row = { dokument_id: id, umschlag_von: "", umschlag_an: ["a@example.org"] };
        await tx`insert into mail_zustellungen ${tx(origin ? { ...row, herkunft: origin } : row)}`;
      });
    await deliver();
    const before = await sql`select * from seals order by id`;

    await migrieren(ziel);

    expect(await sql`select herkunft from mail_zustellungen`).toEqual([{ herkunft: "umschlag" }]);
    expect(await sql`select * from seals where id <= ${before.at(-1)!.id} order by id`).toEqual(before);
    await deliver("journalbericht");
    await expect(deliver("erfunden")).rejects.toThrow(/mail_zustellungen_herkunft/);
    expect(await befunde()).toEqual([]);
  });
});
