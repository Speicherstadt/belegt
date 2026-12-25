import { existsSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lockAuditLog, mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { pruefen } from "../dokumente/dokumente.ts";
import { aufnehmenEinmal } from "../dokumente/doppelt.ts";
import { aktuelle, einordnen, sperreAnlegen, sperreAufheben } from "../einordnung/einordnung.ts";
import { extendRetention } from "../einordnung/retention-extension.ts";
import { createNote } from "../notes/notes.ts";
import { sammeln } from "../ordnung/zuordnung.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { beantragen, bestaetigen, zurueckziehen } from "./loeschung.ts";

/*
 * Was über das Löschen entscheidet, läuft nacheinander (drizzle/0073_loeschung_reihenfolge.sql): Eine Sperre, Einordnung
 * oder Verlängerung, die schon geschrieben ist und noch auf die Hash-Kette wartet, hält eine Bestätigung auf, und
 * keine zwei dieser Wege warten im Kreis aufeinander.
 */
describe.skipIf(!testDatenbankUrl)("Reihenfolge von Einordnen, Sperren, Verlängern und Löschen", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let sql: postgres.Sql;
  let db: Datenbank;
  let n = 0;

  beforeAll(async () => {
    t = await testApp();
    sql = postgres(testDatenbankUrl!, { max: 12, onnotice: () => {} });
    db = drizzle(sql);
  });
  afterAll(async () => {
    await sql?.end();
    await t?.aufraeumen();
  });

  const document = async (art: "beleg" | "frei", entstanden = "2012-05-05") => {
    const bytes = new TextEncoder().encode(`Reihenfolge ${++n}`);
    const r = await aufnehmenEinmal(
      { db, speicher: t.speicher },
      { bytes, dateiname: `r${n}.txt`, quelle: "upload", akteur: "a" },
    );
    await einordnen(db, r.dokument!.id, { art, entstanden }, "a");
    return r.dokument!;
  };
  const requested = async () => {
    const d = await document("beleg");
    return { ...d, request: await beantragen(db, t.speicher, d.id, "a") };
  };
  const waiting = async () =>
    Number(
      (
        await sql`select count(*) as n from pg_locks where locktype = 'advisory' and not granted
                       and database = (select oid from pg_database where datname = current_database())`
      )[0]!.n,
    );
  /** Startet die Arbeiten nacheinander, während eine andere Transaktion die Hash-Kette hält, und gibt sie dann frei */
  async function behindChain(work: (() => Promise<unknown>)[]) {
    const running: Promise<PromiseSettledResult<unknown>[]>[] = [];
    await mitAkteur(db, "sammel", async (tx) => {
      await lockAuditLog(tx);
      for (const [i, w] of work.entries()) {
        running.push(Promise.allSettled([w()]));
        await expect.poll(waiting).toBe(i + 1);
      }
    });
    return (await Promise.all(running)).map((r) => r[0]!.status);
  }

  it("bestätigt keine Löschung an einer Sperre vorbei, die gerade angelegt wird", async () => {
    const d = await requested();
    const status = await behindChain([
      () => sperreAnlegen(db, { grund: "Prüfung", von: "2012-01-01", bis: "2012-12-31" }, "a"),
      () => bestaetigen(db, t.speicher, d.request.id, "b"),
    ]);
    await sql`update sperren set aufgehoben_am = now() where aufgehoben_am is null`;
    expect(status).toEqual(["fulfilled", "rejected"]);
    expect(existsSync(t.speicher.pfad(d.sha256))).toBe(true);
  });

  it("bestätigt keine Löschung an einer Einordnung mit laufender Frist vorbei, und umgekehrt", async () => {
    const [first, second] = [await requested(), await requested()];
    const classify = (id: string) => () => einordnen(db, id, { art: "buecher", entstanden: "2025-05-05" }, "a");
    const confirm = (id: string) => () => bestaetigen(db, t.speicher, id, "b");
    expect(await behindChain([classify(first.id), confirm(first.request.id)])).toEqual(["fulfilled", "rejected"]);
    expect(await behindChain([confirm(second.request.id), classify(second.id)])).toEqual(["fulfilled", "rejected"]);
    expect([first, second].map((d) => existsSync(t.speicher.pfad(d.sha256)))).toEqual([true, false]);
    expect((await aktuelle(db, second.id))?.art).toBe("beleg");
  });

  it("lässt die zuletzt gespeicherte Einordnung gelten, auch aus einer Transaktion, die früher begann", async () => {
    const d = await document("frei");
    await mitAkteur(db, "sammel", async (tx) => {
      await einordnen(db, d.id, { art: "frei", entstanden: "2020-01-01" }, "einzeln");
      await tx.execute(`insert into einordnungen (dokument_id, art, entstanden, frist_bis)
                        values ('${d.id}', 'beleg', '2026-05-05', '2034-12-31')`);
    });
    const [last] = await sql`select new_value ->> 'art' as art from audit_log
      where table_name = 'einordnungen' and new_value ->> 'dokument_id' = ${d.id} order by seq desc limit 1`;
    expect([last?.art, (await aktuelle(db, d.id))?.art]).toEqual(["beleg", "beleg"]);
  });

  // Vorher nahmen beide ihre Sperre am Dokument vor der Hash-Kette, die Löschung danach: Deadlock (40P01)
  it.each([
    ["eine Notiz", (id: string) => createNote(db, id, "Rückfrage", "a")],
    ["eine Verlängerung", (id: string) => extendRetention(db, id, { art: "keine" }, "a")],
  ])("wartet nicht im Kreis, wenn %s auf die Kette wartet und die Löschung sie hält", async (_, work) => {
    const d = await requested();
    const running: Promise<PromiseSettledResult<unknown>[]>[] = [];
    await mitAkteur(db, "b", async (tx) => {
      await lockAuditLog(tx);
      running.push(Promise.allSettled([work(d.id)]));
      await expect.poll(waiting).toBe(1);
      await tx.execute(
        `update loeschungen set bestaetigt_von = 'b', bestaetigt_am = now() where id = '${d.request.id}'`,
      );
    });
    const [[r]] = (await Promise.all(running)) as [PromiseRejectedResult[]];
    expect(String(r!.reason.cause ?? r!.reason)).toMatch(/gelöscht/);
  });

  // Vorher hielt das Zurückziehen (und das Bestätigen) die Zeile des Antrags und wartete auf die Kette
  it("wartet nicht im Kreis, wenn derselbe Antrag gleichzeitig zurückgezogen und neu gestellt oder bestätigt wird", async () => {
    const [first, second] = [await requested(), await requested()];
    const settle = async (work: (() => Promise<unknown>)[]) => {
      const running: Promise<PromiseSettledResult<unknown>[]>[] = [];
      await mitAkteur(db, "sammel", async (tx) => {
        await lockAuditLog(tx);
        for (const [i, w] of work.entries()) {
          running.push(Promise.allSettled([w()]));
          await expect.poll(waiting).toBe(i + 1);
        }
      });
      return (await Promise.all(running)).map(([r]) =>
        r!.status === "fulfilled" ? r!.value : (r!.reason.cause?.code ?? r!.reason.code),
      );
    };
    // Den Antrag gibt es noch, als der zweite an die Reihe kommt
    expect(
      await settle([() => beantragen(db, t.speicher, first.id, "b"), () => zurueckziehen(db, first.request.id, "a")]),
    ).toEqual(["23505", true]);
    const pending = await sql`select count(*)::int as n from offene_entfernungen`;
    expect(
      await settle([
        () => zurueckziehen(db, second.request.id, "a"),
        () => bestaetigen(db, t.speicher, second.request.id, "b"),
      ]),
    ).toEqual([true, null]);
    // Nichts gelöscht, also auch keine Datei zum Entfernen vorgemerkt
    expect(await sql`select count(*)::int as n from offene_entfernungen`).toEqual(pending);
    expect(existsSync(t.speicher.pfad(second.sha256))).toBe(true);
  });

  it("lässt die neue Einordnung und Verlängerung gelten, auch wenn die vorige laut Uhr in der Zukunft liegt", async () => {
    const d = await document("beleg");
    // Wie nach einer zurückgestellten Uhr: Zeilen, die der Trigger noch nicht gestellt hat
    await mitAkteur(db, "a", async (tx) => {
      await tx.execute("alter table einordnungen disable trigger einordnungen_pruefen");
      await tx.execute("alter table verlaengerungen disable trigger verlaengerungen_pruefen");
      await tx.execute(`insert into einordnungen (dokument_id, art, entstanden, frist_bis, erstellt_am)
                        values ('${d.id}', 'beleg', '2012-05-05', '2022-12-31', now() + interval '1 day')`);
      await tx.execute(`insert into verlaengerungen (dokument_id, unbefristet, erstellt_am)
                        values ('${d.id}', true, now() + interval '1 day')`);
      await tx.execute("alter table einordnungen enable trigger einordnungen_pruefen");
      await tx.execute("alter table verlaengerungen enable trigger verlaengerungen_pruefen");
    });
    await extendRetention(db, d.id, { art: "keine" }, "a");
    expect((await sql`select belegt_verlaengert_bis(${d.id}) as bis`)[0]).toEqual({ bis: null });
    await einordnen(db, d.id, { art: "buecher", entstanden: "2025-05-05" }, "a");
    expect((await aktuelle(db, d.id))?.art).toBe("buecher");
  });

  it("bricht bei allen Wegen gleichzeitig nichts wegen eines Deadlocks ab und hält die Regeln ein", async () => {
    const documents = await Promise.all(Array.from({ length: 12 }, () => requested()));
    const upload = (i: number) => {
      const bytes = new TextEncoder().encode(`Nebenher ${i}`);
      return aufnehmenEinmal(
        { db, speicher: t.speicher },
        { bytes, dateiname: `neben ${i}.txt`, quelle: "ordner", akteur: "a", tags: ["Nebenher"] },
      );
    };
    const note = { tagsHinzu: [], tagsWeg: [], felder: [], einordnung: { art: "beleg", entstanden: "2012-06-06" } };
    const ids = documents.map((d) => d.id);
    const results = await Promise.allSettled(
      [
        ...documents.flatMap((d, i) => [
          () => bestaetigen(db, t.speicher, d.request.id, "b"),
          () => (i % 2 ? einordnen(db, d.id, { art: "beleg", entstanden: "2026-02-02" }, "a") : upload(i)),
          () => (i % 3 ? extendRetention(db, d.id, { art: "unbefristet" }, "a") : createNote(db, d.id, "Hallo", "a")),
        ]),
        () => sammeln(db, ids, note as never, "a"),
        () => sammeln(db, [...ids].reverse(), note as never, "a"),
        async () => {
          const s = await sperreAnlegen(db, { grund: "Prüfung", von: "2012-01-01", bis: "2012-12-31" }, "a");
          await sperreAufheben(db, s.id, "a");
        },
      ].map((f) => f()),
    );
    const codes = results.flatMap((r) =>
      r.status === "rejected" ? [(r.reason.cause?.code ?? r.reason.code) as string] : [],
    );
    expect(codes.filter((c) => c !== "23514")).toEqual([]);
    // Wer gelöscht ist, war im Augenblick der Bestätigung löschbar: keine laufende Frist, keine Verlängerung
    const broken = await sql`
      select l.dokument_id from loeschungen l
        join lateral (select * from einordnungen x where x.dokument_id = l.dokument_id
                       order by x.erstellt_am desc, x.id desc limit 1) e on true
       where l.bestaetigt_am is not null
         and (e.frist_bis >= current_date or belegt_verlaengert_bis(l.dokument_id) is not null)`;
    expect([...broken]).toEqual([]);
    for (const d of documents) {
      const [l] = await sql`select 1 from loeschungen where dokument_id = ${d.id} and bestaetigt_am is not null`;
      expect(existsSync(t.speicher.pfad(d.sha256))).toBe(!l);
    }
  });

  it("hat nach allem eine intakte Kette und passende Siegel", async () => {
    expect(await pruefen(db)).toEqual([]);
  });
});
