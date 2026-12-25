import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ansichtenErzeugen } from "../ansicht/ansicht.ts";
import { archivfassungenErzeugen } from "../archivfassung/archivfassung.ts";
import { aufnehmen, type Umgebung } from "../dokumente/dokumente.ts";
import { erechnungenPruefen } from "../erechnung/pruefung.ts";
import { inhalteErzeugen } from "../inhalt/inhalt.ts";
import { ocrVerfuegbar } from "../inhalt/ocr.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { fotoPdf } from "../test-pdf.ts";
import { vorschaubilderErzeugen } from "../vorschaubild/vorschaubild.ts";
import { retryStorageErrors } from "./original.ts";

type App = Awaited<ReturnType<typeof testApp>>;
interface Step {
  table: string;
  /** Bedingung: Der Schritt ist für das Dokument gelungen */
  done: string;
  file: (n: number) => Promise<{ bytes: Uint8Array; dateiname: string }>;
  prepare?: (t: App, id: string) => Promise<unknown>;
  run: (env: Umgebung) => Promise<unknown>;
}

const docx = (n: number) =>
  zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8(`<w:document><w:body><w:p><w:r><w:t>${n}</w:t></w:r></w:p></w:body></w:document>`),
  });
const pdf = async (n: number) => ({ bytes: await fotoPdf({ text: `Seite ${n}` }), dateiname: `${n}.pdf` });
const text = async (n: number) => ({ bytes: strToU8(`Quittung ${n}`), dateiname: `${n}.txt` });

const REPORT = `<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1"><rep:scenarioMatched/><rep:assessment><rep:accept/></rep:assessment></rep:report>`;
const xml = (n: number) =>
  `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><ID>${n}</ID></Invoice>`;

const STEPS: Record<string, Step> = {
  Text: { table: "inhalte", done: "fehler is null", file: text, run: (env) => inhalteErzeugen(env, { ocr: false }) },
  Vorschaubild: {
    table: "vorschaubilder",
    done: "bild is not null",
    file: pdf,
    run: (env) => vorschaubilderErzeugen(env),
  },
  Ansicht: {
    table: "ansichten",
    done: "pdf is not null",
    file: async (n) => ({ bytes: docx(n), dateiname: `${n}.docx` }),
    run: async (env) => ansichtenErzeugen(env, "http://v", { abfragen: async () => new Response("%PDF-1.7") }),
  },
  "E-Rechnung": {
    table: "erechnung_pruefungen",
    done: "gueltig",
    file: async (n) => ({ bytes: strToU8(xml(n)), dateiname: `${n}.xml` }),
    prepare: (t, id) => t.sql`insert into inhalte (dokument_id, erechnung) values (${id}, '{}')`,
    run: (env) => erechnungenPruefen(env, "http://v", { abfragen: async () => new Response(REPORT) }),
  },
  ...(ocrVerfuegbar() && {
    Archivfassung: {
      table: "archivfassungen",
      done: "pdf is not null",
      file: pdf,
      prepare: (t, id) => t.sql`insert into inhalte (dokument_id, text, ocr) values (${id}, 'Text', true)`,
      run: (env) => archivfassungenErzeugen(env),
    } satisfies Step,
  }),
};

/** Eine Datei, die im Speicher fehlt oder beschädigt ist, betrifft nur ihr Dokument; ein Ausfall des Speichers keins */
describe.skipIf(!testDatenbankUrl).each(Object.entries(STEPS))(
  "%s aus dem Speicher",
  { timeout: 60_000 },
  (_name, step) => {
    let t: App;
    const docs: { id: string; sha256: string; bytes: Uint8Array }[] = [];
    beforeAll(async () => {
      t = await testApp();
      for (const n of [1, 2, 3, 4, 5]) {
        const file = await step.file(n);
        const d = await aufnehmen(t, { ...file, quelle: "upload", akteur: "system:test" });
        await step.prepare?.(t, d.id);
        docs.push({ ...d, bytes: file.bytes });
      }
    });
    afterAll(() => t?.aufraeumen());
    const done = async () => {
      const rows = await t.sql.unsafe(`select dokument_id as id from ${step.table} where ${step.done}`);
      return docs.map((d) => rows.some((r) => r.id === d.id));
    };

    it("hält bei einem Ausfall nichts fest, überspringt danach nur die fehlenden und holt sie später nach", async () => {
      const down = () => Promise.reject(new Error("S3 weg"));
      const outage = { ...t, speicher: { ...t.speicher, laden: down, pruefen: down } };
      expect(await step.run(outage)).toMatchObject({ meldung: "Speicher nicht erreichbar" });
      expect(await t.sql.unsafe(`select 1 from ${step.table}`)).toHaveLength(0);

      // Netzlaufwerk nicht eingehängt: Dort liegt ein leerer Ordner
      const root = dirname(dirname(t.speicher.pfad(docs[0]!.sha256)));
      await rename(root, `${root}-weg`);
      await mkdir(root);
      expect(await step.run(t)).toMatchObject({ meldung: "Speicher nicht erreichbar" });
      expect(await t.sql.unsafe(`select 1 from ${step.table}`)).toHaveLength(0);
      await rm(root, { recursive: true });
      await rename(`${root}-weg`, root);

      // Die mittleren, damit es bei jeder Reihenfolge welche dahinter gibt
      await t.speicher.entfernen(docs[1]!.sha256);
      await writeFile(t.speicher.pfad(docs[2]!.sha256), "kaputt");
      // Ein Ordner statt der Datei: Lesen scheitert wie bei fehlenden Rechten, auch als root
      const unreadable = t.speicher.pfad(docs[3]!.sha256);
      await rm(unreadable);
      await mkdir(unreadable);
      for (let i = 0; i < 3; i++) await step.run(t);
      expect(await done()).toEqual([true, false, false, false, true]);

      await rm(unreadable, { recursive: true });
      for (const d of docs.slice(1, 4)) await t.speicher.speichern(d.bytes);
      expect(await retryStorageErrors(t.db)).toBe(3);
      for (let i = 0; i < 2; i++) await step.run(t);
      expect(await done()).toEqual([true, true, true, true, true]);
      expect(await retryStorageErrors(t.db)).toBe(0);
    });
  },
);

/** Mehr, als ein Lauf nimmt: Auch dann kommt das Dokument dahinter dran, und danach ist Ruhe */
it.skipIf(!testDatenbankUrl)("viele unlesbare Dateien stehen nicht dauerhaft vorn", { timeout: 60_000 }, async () => {
  const t = await testApp();
  try {
    const add = async (n: number) => aufnehmen(t, { ...(await text(n)), quelle: "upload", akteur: "system:test" });
    for (let n = 0; n < 25; n++) {
      const path = t.speicher.pfad((await add(n)).sha256);
      await rm(path);
      await mkdir(path);
    }
    const last = await add(99);
    for (let i = 0; i < 2; i++) await inhalteErzeugen(t, { ocr: false });
    expect(await t.sql`select fehler from inhalte where dokument_id = ${last.id}`).toEqual([{ fehler: null }]);
    expect(await inhalteErzeugen(t, { ocr: false })).toEqual({ gelesen: 0, fehler: 0 });
  } finally {
    await t.aufraeumen();
  }
});

/** Drosselt S3 nur einen Teil der Anfragen, ist keine Datei schuld */
it.skipIf(!testDatenbankUrl)("ein Speicher, der drosselt, steht nicht am Dokument", { timeout: 60_000 }, async () => {
  const t = await testApp();
  try {
    for (let n = 0; n < 12; n++) await aufnehmen(t, { ...(await text(n)), quelle: "upload", akteur: "system:test" });
    const calls = { n: 0 };
    const laden = (sha256: string) =>
      calls.n++ % 3 ? Promise.reject(new Error("S3 Lesen: 503 SlowDown")) : t.speicher.laden(sha256);
    const pruefen = () => Promise.reject(new Error("S3 Prüfen: 503 SlowDown"));
    await inhalteErzeugen({ ...t, speicher: { ...t.speicher, laden, pruefen } }, { ocr: false });
    expect(await t.sql`select count(*)::int as n from inhalte where fehler is null`).toEqual([{ n: 12 }]);
  } finally {
    await t.aufraeumen();
  }
});
