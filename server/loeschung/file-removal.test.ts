import { existsSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import { PDFDocument } from "pdf-lib";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lockAuditLog, mitAkteur } from "../db/akteur.ts";
import { checkFiles } from "../dokumente/check-files.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { aufnehmenEinmal, sha256Von } from "../dokumente/doppelt.ts";
import { einordnen } from "../einordnung/einordnung.ts";
import { mailAufnehmen } from "../mail/import.ts";
import { dokumentUebernehmen } from "../paperless/kern.ts";
import { ableiten } from "../seiten/ableiten.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { beantragen, entfernenNachholen } from "./loeschung.ts";

const bytesOf = (text: string) => new TextEncoder().encode(text);

/*
 * Die Datei eines gelöschten Dokuments: entfernt unter der Sperre ihres Hashs und nach einem Absturz vom Worker
 * nachgeholt; keine Aufnahme desselben Inhalts verliert sie, gleich auf welchem Weg.
 */
describe.skipIf(!testDatenbankUrl)("Entfernen der Datei und gleichzeitige Aufnahme", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let sql: postgres.Sql;
  let env: Umgebung;
  let n = 0;

  beforeAll(async () => {
    t = await testApp();
    sql = postgres(testDatenbankUrl!, { max: 12, onnotice: () => {} });
    env = { db: drizzle(sql), speicher: t.speicher };
  });
  afterAll(async () => {
    await sql?.end();
    await t?.aufraeumen();
  });
  beforeEach(() => entfernenNachholen(env.db, t.speicher));

  const upload = (bytes: Uint8Array, e = env) =>
    aufnehmenEinmal(e, { bytes, dateiname: `u${++n}.txt`, quelle: "upload", akteur: "a" });
  const free = async (text = `Frei ${++n}`) => {
    const { dokument } = await upload(bytesOf(text));
    await einordnen(env.db, dokument!.id, { art: "frei", entstanden: "2026-05-05" }, "a");
    return { ...dokument!, bytes: bytesOf(text) };
  };
  const problems = async () => (await checkFiles(env)).befunde;

  /** Der Worker entfernt die Datei einer früheren Löschung genau zwischen Speichern und Zeile der neuen Aufnahme */
  const removedInBetween = (): Umgebung => {
    const seen = new Set<string>();
    return {
      db: env.db,
      speicher: {
        ...t.speicher,
        speichern: async (bytes) => {
          const sha256 = await t.speicher.speichern(bytes);
          if (!seen.has(sha256)) {
            seen.add(sha256);
            await sql`insert into offene_entfernungen (sha256) values (${sha256})`;
            await entfernenNachholen(env.db, t.speicher);
            expect(existsSync(t.speicher.pfad(sha256))).toBe(false);
          }
          return sha256;
        },
      },
    };
  };
  const eml = [
    "From: a@example.org",
    "Subject: Rechnung",
    'Content-Type: multipart/mixed; boundary="g"',
    "",
    "--g",
    'Content-Type: text/plain; name="Rechnung.txt"',
    'Content-Disposition: attachment; filename="Rechnung.txt"',
    "",
    "Anhang der Mail",
    "--g--",
    "",
  ].join("\r\n");
  const paths: [string, (e: Umgebung) => Promise<unknown>][] = [
    ["beim Hochladen", (e) => upload(bytesOf("kommt gleich wieder"), e)],
    ["als Mail mit Anhang", (e) => mailAufnehmen(e, bytesOf(eml), "mail", "a")],
    [
      "aus Paperless-ngx",
      async (e) => {
        const [run] = await mitAkteur(e.db, "a", (tx) =>
          tx.execute<{ id: string }>(
            "insert into importe (art, dateiname, gestartet_von) values ('export', 'p.zip', 'a') returning id",
          ),
        );
        const bytes = bytesOf("aus Paperless");
        const document = {
          id: 1,
          dateiname: "p.txt",
          pruefsumme: sha256Von(bytes),
          titel: "P",
          korrespondent: null,
          dokumenttyp: null,
          tags: [],
          created: null,
          felder: [],
          asn: null,
          notizen: [],
        };
        const prepared = { felder: new Map(), zuordnungen: [] };
        const r = await dokumentUebernehmen(e, run!.id, prepared as never, document as never, bytes);
        expect(r.ergebnis).toBe("uebernommen");
      },
    ],
    [
      "beim Bearbeiten von Seiten",
      async (e) => {
        const pdf = await PDFDocument.create();
        for (const width of [100, 200, 300]) pdf.addPage([width, 200]);
        const { dokument } = await upload(new Uint8Array(await pdf.save()));
        const parts = await ableiten(e, {
          quellen: [dokument!.id],
          auftrag: { operation: "teilen", nach: 1 } as never,
          akteur: "a",
        });
        expect(parts.length).toBeGreaterThan(1);
      },
    ],
  ];
  it.each(paths)(
    "behält die Datei, wenn derselbe Inhalt %s wiederkommt, während der Worker sie entfernt",
    async (_, take) => {
      await take(removedInBetween());
      expect(await problems()).toEqual([]);
    },
  );

  it("behält die Datei, wenn der Inhalt wiederkommt, während die Löschung sie langsam entfernt", async () => {
    const d = await free();
    const started = Promise.withResolvers<void>();
    const slow = {
      ...t.speicher,
      entfernen: async (sha256: string) => {
        started.resolve();
        await new Promise((r) => setTimeout(r, 300));
        await t.speicher.entfernen(sha256);
      },
    };
    const deletion = beantragen(env.db, slow, d.id, "a");
    await started.promise;
    const again = await upload(d.bytes);
    await deletion;
    expect(again.dokument).toBeDefined();
    expect(await problems()).toEqual([]);
  });

  it("hält andere nicht auf, während der Speicher beim Entfernen hängt", async () => {
    const d = await free();
    const other = await free();
    const [started, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const hanging = {
      ...t.speicher,
      entfernen: async () => {
        started.resolve();
        await go.promise;
      },
    };
    const deletion = beantragen(env.db, hanging, d.id, "a");
    await started.promise;
    // Die Hash-Kette ist frei: Sie zu nehmen und ein anderes Dokument zu löschen geht sofort
    await mitAkteur(env.db, "a", async (tx) => {
      await tx.execute("set local lock_timeout = '1s'");
      await lockAuditLog(tx);
    });
    await beantragen(env.db, t.speicher, other.id, "a");
    expect(existsSync(t.speicher.pfad(other.sha256))).toBe(false);
    go.resolve();
    await deletion;
  });

  it("holt das Entfernen nach, wenn der Prozess zwischen Bestätigung und Entfernen endet", async () => {
    const d = await free();
    const dying = postgres(testDatenbankUrl!, {
      max: 2,
      onnotice: () => {},
      connection: { application_name: "stirbt" },
    });
    const dead = Promise.withResolvers<void>();
    const crash = {
      ...t.speicher,
      entfernen: async () => {
        await sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'stirbt'`;
        dead.resolve();
        return new Promise<void>(() => {});
      },
    };
    // Die Antwort kommt nie, die Löschung steht fest
    void beantragen(drizzle(dying), crash, d.id, "a").catch(() => {});
    await dead.promise;
    await dying.end({ timeout: 0 });
    expect(await sql`select 1 from loeschungen where dokument_id = ${d.id} and bestaetigt_am is not null`).toHaveLength(
      1,
    );
    expect(existsSync(t.speicher.pfad(d.sha256))).toBe(true);
    await entfernenNachholen(env.db, t.speicher);
    expect(existsSync(t.speicher.pfad(d.sha256))).toBe(false);
    expect(await sql`select 1 from offene_entfernungen`).toEqual([]);
  });

  it("meldet keine Datei als fehlend, deren Dokument während der Prüfung gelöscht wird", async () => {
    await free();
    const d = await free();
    const state = { first: true };
    const speicher = {
      ...t.speicher,
      laden: async (sha256: string) => {
        if (state.first) {
          state.first = false;
          await beantragen(env.db, t.speicher, d.id, "a");
        }
        return t.speicher.laden(sha256);
      },
    };
    expect((await checkFiles({ db: env.db, speicher })).befunde).toEqual([]);
  });

  it("nennt alte Dateien ohne Dokument, ohne sie zu löschen; vorgemerkte und frische nicht", async () => {
    const [orphan, pending, fresh] = await Promise.all(
      ["verwaist", "vorgemerkt", "gerade erst da"].map((text) => t.speicher.speichern(bytesOf(text))),
    );
    const old = new Date(Date.now() - 2 * 86_400_000);
    for (const sha256 of [orphan!, pending!]) await utimes(t.speicher.pfad(sha256), old, old);
    await sql`insert into offene_entfernungen (sha256) values (${pending!})`;
    const r = await checkFiles(env);
    expect(r.ohneDokument).toEqual({ anzahl: 1, namen: [t.speicher.name(orphan!)] });
    expect(r.befunde).toEqual([]);
    expect([orphan, pending, fresh].map((h) => existsSync(t.speicher.pfad(h!)))).toEqual([true, true, true]);
  });
});
