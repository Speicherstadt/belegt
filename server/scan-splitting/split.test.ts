import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Zustand as FolderState, ordnerEinlesen as readInboxFolder } from "../ordner/ordner.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { seitenPng as renderPagePng } from "../test-seitenbild.ts";
import { DEFAULT_SEPARATOR_CODE, separatorSheetPdf } from "./separator-sheet.ts";
import {
  createConcurrencyLimiter,
  MAX_STACK_PAGES,
  partFilename,
  partitionPages,
  splitScanFile,
  splitStackInWorker,
} from "./split.ts";

describe("teilbereiche", () => {
  it("teilt an den Trennblättern und lässt sie weg", () => {
    expect(partitionPages(4, [1])).toEqual([[0], [2, 3]]);
    expect(partitionPages(6, [2, 4])).toEqual([[0, 1], [3], [5]]);
  });

  it("lässt leere Teile weg: Trennblatt vorn, hinten oder doppelt", () => {
    expect(partitionPages(5, [0, 2, 3])).toEqual([[1], [4]]);
    expect(partitionPages(3, [2])).toEqual([[0, 1]]);
  });

  it("ohne Trennblatt oder nur mit Trennblättern bleibt das PDF, wie es ist", () => {
    expect(partitionPages(3, [])).toBeNull();
    expect(partitionPages(2, [0, 1])).toBeNull();
  });
});

describe("teilName", () => {
  it("hängt die Nummer des Teils an", () => {
    expect(partFilename("scan.pdf", 1)).toBe("scan-1.pdf");
    expect(partFilename("Stapel.PDF", 2)).toBe("Stapel-2.pdf");
    expect(partFilename("ohne-endung", 3)).toBe("ohne-endung-3.pdf");
  });
});

describe("begrenzt", () => {
  it("lässt höchstens max Arbeiten zugleich laufen, weitere warten, über die Warteschlange hinaus null", async () => {
    const limit = createConcurrencyLimiter(1, 1);
    let running = 0;
    let peak = 0;
    const release: (() => void)[] = [];
    const work = () =>
      new Promise<string>((ok) => {
        running++;
        peak = Math.max(peak, running);
        release.push(() => {
          running--;
          ok("fertig");
        });
      });
    const a = limit(work);
    const b = limit(work);
    // Eine läuft, eine wartet: die dritte bekommt keinen Platz
    expect(await limit(work)).toBeNull();
    await Promise.resolve();
    release.shift()!();
    expect(await a).toBe("fertig");
    await new Promise((r) => setTimeout(r, 0));
    release.shift()!();
    expect(await b).toBe("fertig");
    expect(peak).toBe(1);
  });
});

/**
 * Ein Stapel: Seite A, Trennblatt, Seiten B und C. kennung steht auf jeder Seite; damit ist es ein anderer Stapel mit
 * anderen Teilen, denn dieselbe Datei nimmt Belegt nur einmal auf (server/dokumente/doppelt.ts)
 */
async function scanStack(separatorSheet?: Uint8Array, label = ""): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = (text: string) => doc.addPage([595, 842]).drawText(`${text}${label}`, { x: 50, y: 700, font, size: 24 });
  page("Rechnung A");
  if (separatorSheet) {
    const [sheet] = await doc.copyPages(await PDFDocument.load(separatorSheet), [0]);
    doc.addPage(sheet);
  }
  page("Rechnung B Seite 1");
  page("Rechnung B Seite 2");
  return doc.save();
}

const pageCount = async (pdf: Uint8Array) => (await PDFDocument.load(pdf)).getPageCount();

describe("Trennblätter", { timeout: 60_000 }, () => {
  let withSeparator: Uint8Array;
  beforeAll(async () => {
    withSeparator = await scanStack(await separatorSheetPdf());
  });

  it("teilt einen Stapel am Trennblatt in zwei PDFs mit 1 und 2 Seiten", async () => {
    const parts = await splitStackInWorker(withSeparator, DEFAULT_SEPARATOR_CODE);
    expect(parts).toHaveLength(2);
    expect(await pageCount(parts![0]!)).toBe(1);
    expect(await pageCount(parts![1]!)).toBe(2);
  });

  it("teilt jedes Mal gleich: Dasselbe Teil hat immer dieselben Bytes", async () => {
    const parts = await splitStackInWorker(withSeparator, DEFAULT_SEPARATOR_CODE);
    expect(parts).toEqual(await splitStackInWorker(withSeparator, DEFAULT_SEPARATOR_CODE));
  });

  it("teilt nicht ohne Trennblatt, nicht an einem anderen Code und nicht, was kein PDF ist", async () => {
    expect(await splitStackInWorker(await scanStack(), DEFAULT_SEPARATOR_CODE)).toBeNull();
    expect(
      await splitStackInWorker(await scanStack(await separatorSheetPdf("ANDERER-CODE")), DEFAULT_SEPARATOR_CODE),
    ).toBeNull();
    expect(
      await splitScanFile(new TextEncoder().encode("kein PDF"), "x.txt", { code: DEFAULT_SEPARATOR_CODE }),
    ).toBeNull();
  });

  it("erkennt ein gescanntes Trennblatt (Bild mit 200 dpi, leicht verkleinert)", async () => {
    // A4 mit 200 dpi sind 1654 Pixel Breite
    const scan = await PDFDocument.create();
    const image = await scan.embedPng(await renderPagePng(await separatorSheetPdf(), 1654));
    scan.addPage([595, 842]).drawImage(image, { x: 20, y: 30, width: 555, height: 785 });
    expect(await splitStackInWorker(await scanStack(await scan.save()), DEFAULT_SEPARATOR_CODE)).toHaveLength(2);
  });

  it("liest einen eigenen Code aus TRENNBLATT_CODE", async () => {
    const parts = await splitStackInWorker(await scanStack(await separatorSheetPdf("FIRMA-TRENNER")), "FIRMA-TRENNER");
    expect(parts).toHaveLength(2);
  });

  it("teilt einen Stapel mit mehr als MAX_SEITEN Seiten nicht", async () => {
    const doc = await PDFDocument.load(withSeparator);
    const [sheet] = await doc.copyPages(await PDFDocument.load(await scanStack()), [0]);
    for (let i = 0; i < MAX_STACK_PAGES; i++) doc.addPage(i === 0 ? sheet : [100, 100]);
    expect(await splitStackInWorker(await doc.save(), DEFAULT_SEPARATOR_CODE)).toBeNull();
  });

  it("rendert riesige Seiten verkleinert, statt minutenlang zu rechnen", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 10; i++) doc.addPage([3000, 3000]).drawCircle({ x: 1500, y: 1500, size: 1400 });
    // Kein Trennblatt darin: nichts zu teilen, aber in der Zeit durch
    await expect(splitStackInWorker(await doc.save(), DEFAULT_SEPARATOR_CODE, 10_000)).resolves.toBeNull();
  });

  it("bricht ein kaputtes PDF im Kind ab, statt den Worker aufzuhalten", async () => {
    const invalidPdf = new TextEncoder().encode("%PDF-1.7\nkein echtes PDF");
    await expect(splitStackInWorker(invalidPdf, DEFAULT_SEPARATOR_CODE)).rejects.toThrow();
    await expect(splitStackInWorker(withSeparator, DEFAULT_SEPARATOR_CODE, 1)).rejects.toThrow(/abgebrochen/);
  });

  it("lässt nach dem Zeitlimit nichts weiterlaufen und nichts liegen", async () => {
    // Wenige KB, aber so viele große Seiten, wie ein Stapel haben darf: Das Rastern dauert länger als das Zeitlimit
    const doc = await PDFDocument.create();
    for (let i = 0; i < MAX_STACK_PAGES; i++) doc.addPage([3000, 3000]).drawCircle({ x: 1500, y: 1500, size: 1400 });
    const largePdf = await doc.save();
    const tempDirectory = await mkdtemp(join(tmpdir(), "belegt-zeitlimit-"));
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = tempDirectory;
    const running = () => {
      try {
        return execFileSync("pgrep", ["-f", tempDirectory], { encoding: "utf8" }).trim();
      } catch {
        return "";
      }
    };
    try {
      await expect(splitStackInWorker(largePdf, DEFAULT_SEPARATOR_CODE, 2_000)).rejects.toThrow(/abgebrochen/);
      await new Promise((r) => setTimeout(r, 1_000));
      expect(running(), "ein Prozess des Teilens läuft noch").toBe("");
      // Auch die Seitenbilder des abgebrochenen Teilens bleiben nicht liegen
      expect(await readdir(tempDirectory)).toEqual([]);
    } finally {
      process.env.TMPDIR = previous;
      if (previous === undefined) delete process.env.TMPDIR;
      for (const pid of running().split("\n").filter(Boolean)) process.kill(Number(pid), "SIGKILL");
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });

  describe.skipIf(!testDatabaseUrl)("im Archiv", () => {
    let t: Awaited<ReturnType<typeof testApp>>;
    let cookie: string;
    let root: string;
    // biome-ignore lint/suspicious/noDuplicateTestHooks: Biome sieht describe.skipIf nicht als eigenen Block
    beforeAll(async () => {
      t = await testApp();
      cookie = (await t.registrieren("anna@example.org")).cookie;
      root = await mkdtemp(join(tmpdir(), "belegt-stapel-"));
    });
    afterAll(async () => {
      await t?.aufraeumen();
      await rm(root, { recursive: true, force: true });
    });
    const documents = (pattern: string) =>
      t.sql`select dateiname, quelle, sha256 from dokumente where dateiname like ${pattern} order by dateiname`;

    it("nimmt einen Stapel aus dem Ordner als zwei Dokumente auf, ohne den Stapel selbst", async () => {
      const directory = join(root, "eingang");
      await mkdir(directory);
      await writeFile(join(directory, "stapel.pdf"), withSeparator);
      let state: FolderState = new Map();
      const split = (bytes: Uint8Array, name: string) => splitScanFile(bytes, name, { code: DEFAULT_SEPARATOR_CODE });
      for (let i = 0; i < 2; i++)
        state = (await readInboxFolder(t, { ordner: directory, zustand: state, teilen: split })).zustand;
      expect(await readdir(directory)).toEqual([]);
      const d = await documents("stapel%");
      expect(d.map((x) => [x.dateiname, x.quelle])).toEqual([
        ["stapel-1.pdf", "ordner"],
        ["stapel-2.pdf", "ordner"],
      ]);
      expect(await pageCount(new Uint8Array(await t.speicher.laden(d[1]!.sha256)))).toBe(2);
    });

    async function upload(bytes: Uint8Array, name: string, query = "") {
      const form = new FormData();
      form.append("datei", new File([new Uint8Array(bytes)], name));
      return t.anfrage(`/api/dokumente${query}`, { method: "POST", body: form }, cookie);
    }

    it("teilt beim Upload nur mit ?trennen=1", async () => {
      const unsplit = await upload(withSeparator, "upload.pdf");
      expect(unsplit.status).toBe(201);
      expect((await unsplit.json()).dateiname).toBe("upload.pdf");
      // Liegt der Stapel schon ungeteilt im Archiv, wird er nicht noch einmal geteilt
      expect((await upload(withSeparator, "geteilt.pdf", "?trennen=1")).status).toBe(409);
      const res = await upload(await scanStack(await separatorSheetPdf(), " (Upload)"), "geteilt.pdf", "?trennen=1");
      expect(res.status).toBe(201);
      const { dokumente: parts } = await res.json();
      expect(parts.map((d: { dateiname: string; quelle: string }) => [d.dateiname, d.quelle])).toEqual([
        ["geteilt-1.pdf", "upload"],
        ["geteilt-2.pdf", "upload"],
      ]);
      expect(parts[1].asn).toBe(parts[0].asn + 1);
      // Ohne Trennblatt: ein Dokument, unverändert
      const individual = await (
        await upload(await scanStack(undefined, " (einzeln)"), "einzeln.pdf", "?trennen=1")
      ).json();
      expect(individual.dokumente.map((d: { dateiname: string }) => d.dateiname)).toEqual(["einzeln.pdf"]);
    });

    it("liefert das Trennblatt als PDF zum Herunterladen", async () => {
      const res = await t.anfrage("/api/trennblatt.pdf", {}, cookie);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toContain("attachment");
      const pdf = new Uint8Array(await res.arrayBuffer());
      expect(await splitStackInWorker(await scanStack(pdf), DEFAULT_SEPARATOR_CODE)).toHaveLength(2);
      expect((await t.anfrage("/api/trennblatt.pdf")).status).toBe(401);
    });
  });
});
