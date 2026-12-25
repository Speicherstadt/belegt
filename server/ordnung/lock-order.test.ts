import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lockAuditLog, mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { aufnehmenEinmal } from "../dokumente/doppelt.ts";
import { einordnen } from "../einordnung/einordnung.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { korrespondentAendern, korrespondentAnlegen, korrespondentMitNamen } from "./korrespondenten.ts";
import {
  dokumenttypAendern,
  dokumenttypAnlegen,
  dokumenttypMitNamen,
  feldAendern,
  feldAnlegen,
  tagAendern,
  tagAnlegen,
  tagMitNamen,
} from "./ordnung.ts";

/*
 * Ein Import (Paperless-ngx, Sammelbearbeitung) hält die Hash-Kette und legt Namen an. Legt jemand gleichzeitig denselben
 * Namen an, nimmt auch er zuerst die Kette: Hielte er schon den Eintrag im eindeutigen Index, warteten beide im Kreis.
 */
describe.skipIf(!testDatenbankUrl)("Gleicher neuer Name neben einem laufenden Import", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let sql: postgres.Sql;
  let db: Datenbank;

  beforeAll(async () => {
    t = await testApp();
    sql = postgres(testDatenbankUrl!, { max: 6, onnotice: () => {} });
    db = drizzle(sql);
  });
  afterAll(async () => {
    await sql?.end();
    await t?.aufraeumen();
  });

  const byName = {
    korrespondent: korrespondentMitNamen,
    tag: tagMitNamen,
    dokumenttyp: dokumenttypMitNamen,
    feld: (tx: Tx, name: string) => tx.execute(`insert into felder (name, typ) values ('${name}', 'text')`),
  };
  const document = async () => {
    const bytes = new TextEncoder().encode("Neuer Name");
    const r = await aufnehmenEinmal(t, { bytes, dateiname: "n.txt", quelle: "upload", akteur: "a" });
    return r.dokument!.id;
  };
  const tag = (name: string) => ({ name, farbe: "blau" }) as Parameters<typeof tagAnlegen>[1];
  const party = (name: string) => ({ name, vorgabeArt: null });
  const cases: [string, keyof typeof byName, (name: string) => Promise<() => Promise<unknown>>][] = [
    ["Korrespondent anlegen", "korrespondent", async (name) => () => korrespondentAnlegen(db, party(name), "a")],
    [
      "Korrespondent umbenennen",
      "korrespondent",
      async (name) => {
        const { id } = await korrespondentAnlegen(db, party("Alt"), "a");
        return () => korrespondentAendern(db, id, { name }, "a");
      },
    ],
    [
      "mit neuem Korrespondenten einordnen",
      "korrespondent",
      async (name) => {
        const id = await document();
        return () => einordnen(db, id, { art: "beleg", entstanden: "2026-05-05", korrespondent: name }, "a");
      },
    ],
    ["Tag anlegen", "tag", async (name) => () => tagAnlegen(db, tag(name), "a")],
    [
      "Tag umbenennen",
      "tag",
      async (name) => {
        const { id } = await tagAnlegen(db, tag("Alt"), "a");
        return () => tagAendern(db, id, { name }, "a");
      },
    ],
    ["Dokumenttyp anlegen", "dokumenttyp", async (name) => () => dokumenttypAnlegen(db, party(name), "a")],
    [
      "Dokumenttyp umbenennen",
      "dokumenttyp",
      async (name) => {
        const { id } = await dokumenttypAnlegen(db, party("Alt"), "a");
        return () => dokumenttypAendern(db, id, { name }, "a");
      },
    ],
    ["Feld anlegen", "feld", async (name) => () => feldAnlegen(db, { name, typ: "text", optionen: [] }, "a")],
    [
      "Feld umbenennen",
      "feld",
      async (name) => {
        const { id } = await feldAnlegen(db, { name: "Alt", typ: "text", optionen: [] }, "a");
        return () => feldAendern(db, id, { name }, "a");
      },
    ],
  ];

  it.each(cases)("%s: kein Deadlock", async (title, kind, prepare) => {
    const work = await prepare(title);
    const running: Promise<unknown>[] = [];
    await mitAkteur(db, "import", async (tx) => {
      await lockAuditLog(tx);
      running.push(work().catch((err) => err.message));
      const waiting = () =>
        sql`select 1 from pg_locks where locktype = 'advisory' and not granted
              and database = (select oid from pg_database where datname = current_database())`;
      await expect.poll(async () => (await waiting()).length).toBe(1);
      await byName[kind](tx, title);
    });
    // Der Import gelingt; der andere bekommt den vorhandenen Eintrag oder den üblichen Konflikt
    const [result] = await Promise.all(running);
    expect(title.includes("einordnen") ? (result as { korrespondent: string }).korrespondent : result).toBe(
      title.includes("einordnen") ? title : "Den Namen gibt es schon",
    );
  });
});
