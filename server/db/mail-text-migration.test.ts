import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mailZuDokument } from "../mail/import.ts";
import { testDatenbankUrl } from "../test-db.ts";
import type { Datenbank } from "./client.ts";
import { MIGRATIONEN, migrieren } from "./migrieren.ts";

/*
 * Mails aus dem Bestand vor drizzle/0075_mailtext_getrennt.sql: Ihr Text steht in der versiegelten Zeile und bleibt dort,
 * mit gültigem Siegel. Neue Mails nimmt Postgres nur noch ohne Text in dieser Zeile an.
 */
describe.skipIf(!testDatenbankUrl)("Migration: Text der Mails getrennt von ihrem Siegel", () => {
  const url = new URL(testDatenbankUrl ?? "postgres://ohne/datenbank");
  const name = `${decodeURIComponent(url.pathname.slice(1))}_mailtext`;
  const target = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  let folder: string;
  let sql: postgres.Sql;

  async function admin(work: (sql: postgres.Sql) => Promise<unknown>) {
    const a = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await work(a);
    } finally {
      await a.end();
    }
  }
  const addMail = (n: number, text: string | null) =>
    sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
        values (${String(n).repeat(64)}, 1, 'message/rfc822', ${`m${n}.eml`}, 'mail') returning id`;
      await tx`insert into mails ${tx({ dokument_id: d!.id, verweise: [], an: ["b@example.org"], kopie: [], betreff: `M${n}`, text })}`;
      return d!.id as string;
    });
  const problems = async () => [...(await sql`select * from belegt_integrity_problems(100)`)];
  const history = async () => [
    [...(await sql`select to_jsonb(s) as z from seals s order by id`)],
    [...(await sql`select seq, row_hash from audit_log order by seq`)],
  ];

  beforeAll(async () => {
    await admin(async (a) => {
      await a`drop database if exists ${a(name)} with (force)`;
      await a`create database ${a(name)}`;
    });
    folder = await mkdtemp(join(tmpdir(), "belegt-migration-"));
    await cp(MIGRATIONEN, folder, { recursive: true });
    const file = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(file, "utf8"));
    const end = journal.entries.findIndex((e: { tag: string }) => e.tag === "0075_mailtext_getrennt");
    expect(end).toBeGreaterThan(0);
    await writeFile(file, JSON.stringify({ ...journal, entries: journal.entries.slice(0, end) }));
    await migrieren(target, folder);
    sql = postgres(target, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql?.end();
    await admin((a) => a`drop database if exists ${a(name)} with (force)`);
    await rm(folder, { recursive: true, force: true });
  });

  it("lässt den Bestand, wie er ist, und nimmt Text in der versiegelten Zeile nicht mehr an", async () => {
    const old = await addMail(1, "Alter Text");
    const before = await history();
    await migrieren(target);

    expect(await history()).toEqual(before);
    expect(await problems()).toEqual([]);
    expect(await mailZuDokument(drizzle(sql) as unknown as Datenbank, old)).toMatchObject({ text: "Alter Text" });

    await expect(addMail(2, "Neuer Text")).rejects.toThrow(/mails_text_getrennt/);
    await addMail(3, null);
    expect(await problems()).toEqual([]);
  });
});
