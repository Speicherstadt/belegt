import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { type FolderState, isIgnored, readInboxFolder, stablePaths, subfolders } from "./inbox-folder.ts";

describe("stabile", () => {
  it("nimmt nur, was beim letzten Blick schon mit derselben Größe und Zeit da war", () => {
    const previous: FolderState = new Map([
      ["fertig.pdf", { size: 10, mtimeMs: 1 }],
      ["waechst.pdf", { size: 5, mtimeMs: 1 }],
      ["beruehrt.pdf", { size: 7, mtimeMs: 1 }],
    ]);
    const current: FolderState = new Map([
      ["fertig.pdf", { size: 10, mtimeMs: 1 }],
      ["waechst.pdf", { size: 9, mtimeMs: 2 }],
      ["beruehrt.pdf", { size: 7, mtimeMs: 2 }],
      ["neu.pdf", { size: 3, mtimeMs: 1 }],
    ]);
    expect(stablePaths(previous, current)).toEqual(["fertig.pdf"]);
    expect(stablePaths(new Map(), current)).toEqual([]);
  });
});

describe("unterordner", () => {
  it("nennt jede Ebene über der Datei, oben im Ordner keine", () => {
    expect(subfolders(join("Steuer", "2026", "a.pdf"))).toEqual(["Steuer", "2026"]);
    expect(subfolders("a.pdf")).toEqual([]);
  });
});

describe("ignoriert", () => {
  it("lässt versteckte und temporäre Dateien liegen", () => {
    for (const name of [".DS_Store", ".scan.pdf", "~$brief.docx", "scan.pdf~", "scan.tmp", "x.part", "y.crdownload"])
      expect(isIgnored(name), name).toBe(true);
    for (const name of ["scan.pdf", "Rechnung 2026.PDF", "foto.jpg"]) expect(isIgnored(name), name).toBe(false);
  });
});

describe.skipIf(!testDatabaseUrl)("Eingangsordner gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let root: string;
  let directory: string;
  let state: FolderState;
  let n = 0;

  beforeAll(async () => {
    t = await testApp();
    root = await mkdtemp(join(tmpdir(), "belegt-ordner-"));
  });
  afterAll(async () => {
    await t?.aufraeumen();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    directory = join(root, `eingang-${++n}`);
    await mkdir(directory);
    state = new Map();
  });

  async function poll(split?: Parameters<typeof readInboxFolder>[1]["split"], tagSubfolders = false) {
    const r = await readInboxFolder({ db: t.db, speicher: t.speicher }, { directory, state, split, tagSubfolders });
    state = r.state;
    return r.result;
  }
  const documents = (filename: string) =>
    t.sql`select d.quelle, d.sha256, a.nummer from dokumente d join archivnummern a on a.dokument_id = d.id
           where d.dateiname = ${filename}`;

  it("nimmt eine neue Datei beim zweiten Blick auf, mit Quelle ordner, und entfernt sie danach", async () => {
    await writeFile(join(directory, "scan-1.pdf"), "%PDF-1.7\n% Scan eins\n");
    expect(await poll()).toMatchObject({ imported: 0 });
    expect(await readdir(directory)).toEqual(["scan-1.pdf"]);
    expect(await poll()).toMatchObject({ imported: 1, duplicates: 0, failed: [], retry: [] });
    expect(await readdir(directory)).toEqual([]);
    const [d] = await documents("scan-1.pdf");
    expect(d).toMatchObject({ quelle: "ordner" });
    const [entry] =
      await t.sql`select actor from audit_log where table_name = 'dokumente' and new_value ->> 'dateiname' = 'scan-1.pdf'`;
    expect(entry!.actor).toBe("system:ordner");
  });

  it("wartet, solange der Scanner noch schreibt", async () => {
    const path = join(directory, "langsam.pdf");
    await writeFile(path, "%PDF-1.7\n");
    await poll();
    await writeFile(path, "%PDF-1.7\n% weitere Seite\n");
    await utimes(path, new Date(), new Date(Date.now() + 5000));
    expect(await poll()).toMatchObject({ imported: 0 });
    expect(await readdir(directory)).toEqual(["langsam.pdf"]);
    expect(await poll()).toMatchObject({ imported: 1 });
    expect((await t.speicher.laden((await documents("langsam.pdf"))[0]!.sha256)).toString()).toContain("weitere Seite");
  });

  it("entfernt eine Datei, die schon im Archiv liegt, ohne sie doppelt aufzunehmen", async () => {
    await writeFile(join(directory, "erst.pdf"), "%PDF-1.7\n% gleich\n");
    await poll();
    await poll();
    const [firstEntry] = await t.sql`select a.nummer from dokumente d join archivnummern a on a.dokument_id = d.id
      where d.dateiname = 'erst.pdf'`;
    await mkdir(join(directory, "Steuer"));
    await writeFile(join(directory, "Steuer", "nochmal.pdf"), "%PDF-1.7\n% gleich\n");
    await poll();
    // Der Treffer nennt Datei und Archivnummer des vorhandenen Dokuments; der Worker schreibt ihn ins Log
    expect(await poll()).toMatchObject({
      imported: 0,
      duplicates: 1,
      duplicateFiles: [{ path: "Steuer/nochmal.pdf", asn: Number(firstEntry!.nummer) }],
    });
    expect(await readdir(directory)).toEqual(["Steuer"]);
    expect(await documents("nochmal.pdf")).toHaveLength(0);
  });

  it.each(["fehlt", "ist beschädigt"])(
    "legt das Original aus der Datei neu ab, wenn es im Speicher %s, statt die letzte Kopie zu entfernen",
    async (state) => {
      const bytes = Buffer.from(`%PDF-1.7\n% heil ${state}\n`);
      await writeFile(join(directory, "heil.pdf"), bytes);
      await poll();
      await poll();
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (state === "fehlt") await t.speicher.entfernen(sha256);
      else await writeFile(t.speicher.pfad(sha256), "kaputt");
      await writeFile(join(directory, "nochmal.pdf"), bytes);
      await poll();
      expect(await poll()).toMatchObject({ imported: 0, duplicates: 1, retry: [] });
      expect(await readdir(directory)).toEqual([]);
      expect((await t.speicher.laden(sha256)).equals(bytes)).toBe(true);
    },
  );

  it("lässt die Datei liegen, solange sich das fehlende Original nicht ablegen lässt", async () => {
    const bytes = Buffer.from("%PDF-1.7\n% voll\n");
    await writeFile(join(directory, "voll.pdf"), bytes);
    await poll();
    await poll();
    await writeFile(join(directory, "voll-2.pdf"), bytes);
    await poll();
    const speicher = { ...t.speicher, speichern: () => Promise.reject(new Error("kein Platz")) };
    const r = await readInboxFolder({ db: t.db, speicher }, { directory: directory, state: state });
    expect(r.result).toMatchObject({ duplicates: 0, retry: [{ path: "voll-2.pdf", message: "kein Platz" }] });
    expect(await readdir(directory)).toEqual(["voll-2.pdf"]);
  });

  it("behält die Datei in fehler/, wenn das Original im Speicher beschädigt bleibt, auch bei einem neuen Dokument", async () => {
    // Wie der Bucket (s3.ts): Liegt unter dem Namen etwas, schreibt speichern nichts
    const speicher = {
      ...t.speicher,
      speichern: async (bytes: Uint8Array) => {
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        return (await t.speicher.pruefen(sha256)) === "fehlt" ? t.speicher.speichern(bytes) : sha256;
      },
    };
    const look = async () => {
      const r = await readInboxFolder({ db: t.db, speicher }, { directory: directory, state: state });
      state = r.state;
      return r.result;
    };
    const bytes = Buffer.from("%PDF-1.7\n% Bucket\n");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await mkdir(join(t.speicher.pfad(sha256), ".."), { recursive: true });
    await writeFile(t.speicher.pfad(sha256), "kaputt");
    for (const [name, imported] of [
      ["neu.pdf", 1],
      ["dublette.pdf", 0],
    ] as const) {
      await writeFile(join(directory, name), bytes);
      await look();
      const e = await look();
      expect(e).toMatchObject({ imported, duplicates: 1 - imported, retry: [], failed: [{ path: name }] });
      expect(e.failed[0]!.message).toContain("beschädigt");
    }
    expect((await readdir(join(directory, "fehler"))).sort()).toEqual(["dublette.pdf", "neu.pdf"]);
    expect((await readFile(join(directory, "fehler", "dublette.pdf"))).equals(bytes)).toBe(true);
    // Ist das Original wieder heil oder fehlt es ganz, verschwindet die Datei wie sonst
    await t.speicher.entfernen(sha256);
    await writeFile(join(directory, "wieder.pdf"), bytes);
    await look();
    expect(await look()).toMatchObject({ duplicates: 1, failed: [], retry: [] });
    expect(await readdir(directory)).toEqual(["fehler"]);
    expect((await t.speicher.laden(sha256)).equals(bytes)).toBe(true);
  });

  it("nennt eine Datei, deren Name kein UTF-8 ist, und nimmt die übrigen auf", async () => {
    await writeFile(
      Buffer.concat([Buffer.from(`${directory}/M`), Buffer.from([0xfc]), Buffer.from("ller.pdf")]),
      "%PDF",
    );
    await writeFile(join(directory, "gut.pdf"), "%PDF-1.7\n% gut\n");
    await poll();
    const e = await poll();
    expect(e).toMatchObject({ imported: 1, skippedFolders: [{ path: "M\uFFFDller.pdf" }] });
    expect(e.skippedFolders[0]!.message).toContain("UTF-8");
    expect(await readdir(directory)).toHaveLength(1);
  });

  it("verschiebt zu große Dateien sofort nach fehler/, leere erst nach 10 Minuten, und löscht sie nicht", async () => {
    const emptyFile = join(directory, "leer.pdf");
    await writeFile(emptyFile, "");
    const oversizedFile = join(directory, "gross.pdf");
    await writeFile(oversizedFile, "");
    // Eine Datei mit Loch: groß im Verzeichnis, ohne 100 MB zu schreiben
    await truncate(oversizedFile, 100 * 1024 * 1024 + 1);
    await poll();
    const e = await poll();
    expect(e.imported).toBe(0);
    expect(e.failed.map((f) => f.path)).toEqual(["gross.pdf"]);
    // Eine leere Datei hat der Scanner vielleicht nur angelegt und schreibt gleich hinein
    expect((await readdir(directory)).sort()).toEqual(["fehler", "leer.pdf"]);
    expect(await poll()).toMatchObject({ failed: [] });
    const oldTime = new Date(Date.now() - 11 * 60_000);
    await utimes(emptyFile, oldTime, oldTime);
    await poll();
    expect((await poll()).failed.map((f) => f.path)).toEqual(["leer.pdf"]);
    expect((await readdir(join(directory, "fehler"))).sort()).toEqual(["gross.pdf", "leer.pdf"]);
    // fehler/ selbst wird nicht wieder eingelesen
    await poll();
    expect(await poll()).toMatchObject({ imported: 0, failed: [] });
  });

  it("liest Unterordner, lässt versteckte Dateien liegen und folgt keinem Symlink nach außen", async () => {
    await mkdir(join(directory, "Rechnungen", "2026"), { recursive: true });
    await writeFile(join(directory, "Rechnungen", "2026", "strom.pdf"), "%PDF-1.7\n% Strom\n");
    await writeFile(join(directory, ".versteckt.pdf"), "%PDF-1.7\n% versteckt\n");
    const outside = join(root, `draussen-${n}`);
    await mkdir(outside);
    await writeFile(join(outside, "geheim.pdf"), "%PDF-1.7\n% geheim\n");
    await symlink(outside, join(directory, "link-ordner"));
    await symlink(join(outside, "geheim.pdf"), join(directory, "link.pdf"));
    await poll();
    expect(await poll()).toMatchObject({ imported: 1, failed: [] });
    expect(await documents("strom.pdf")).toHaveLength(1);
    expect(await documents("geheim.pdf")).toHaveLength(0);
    expect(await documents("link.pdf")).toHaveLength(0);
    expect((await readdir(directory)).sort()).toEqual([".versteckt.pdf", "Rechnungen", "link-ordner", "link.pdf"]);
    expect(await readFile(join(outside, "geheim.pdf"), "utf8")).toContain("geheim");
  });

  it("folgt keinem Unterordner, der während des Blicks durch einen Symlink nach außen ersetzt wird", async () => {
    for (const u of ["a", "b"]) {
      await mkdir(join(directory, u));
      await writeFile(join(directory, u, `${u}.pdf`), `%PDF-1.7\n% innen ${u}\n`);
    }
    await poll();
    const outside = join(root, `draussen-tausch-${n}`);
    let swapped = false;
    // Während der erste Teil aufgenommen wird, tauscht jemand beide Unterordner gegen Symlinks nach draußen
    const swap = async () => {
      if (!swapped) {
        swapped = true;
        for (const u of ["a", "b"]) {
          await mkdir(join(outside, u), { recursive: true });
          await writeFile(join(outside, u, `${u}.pdf`), `%PDF-1.7\n% geheim ${u}\n`);
          await rename(join(directory, u), join(directory, `${u}-alt`));
          await symlink(join(outside, u), join(directory, u));
        }
      }
      return null;
    };
    await poll(swap);
    for (const u of ["a", "b"])
      expect(await readFile(join(outside, u, `${u}.pdf`), "utf8"), `${u}.pdf draußen`).toContain("geheim");
    const shas = (await t.sql<{ sha256: string }[]>`select sha256 from dokumente`).map((z) => z.sha256);
    for (const u of ["a", "b"]) {
      const sha = createHash("sha256").update(`%PDF-1.7\n% geheim ${u}\n`).digest("hex");
      expect(shas, `geheim ${u} nicht im Archiv`).not.toContain(sha);
    }
  });

  it("entfernt eine Datei nicht, die während der Aufnahme weiter geschrieben wird", async () => {
    const path = join(directory, "langsam.pdf");
    await writeFile(path, "%PDF-1.7\n% Seite 1\n");
    await poll();
    // Der Scanner schreibt nach einer Pause weiter, während Belegt die ersten Seiten aufnimmt
    const continueWriting = async () => {
      await appendFile(path, "% Seite 2\n");
      return null;
    };
    expect(await poll(continueWriting)).toMatchObject({ imported: 1, retry: [{ path: "langsam.pdf" }] });
    expect(await readFile(path, "utf8")).toContain("Seite 2");
    // Wieder stabil: die vollständige Datei kommt ins Archiv
    await poll();
    expect(await poll()).toMatchObject({ imported: 1, retry: [] });
    expect(await readdir(directory)).toEqual([]);
  });

  it("überspringt einen Unterordner, der sich nicht lesen lässt, und nimmt den Rest auf", async () => {
    await mkdir(join(directory, "gesperrt"));
    await writeFile(join(directory, "gesperrt", "x.pdf"), "%PDF-1.7\n% gesperrt\n");
    await writeFile(join(directory, "frei.pdf"), "%PDF-1.7\n% frei\n");
    // Als root greifen Rechte nicht; die Sperre stellt ein readdir nach, das an diesem Ordner scheitert
    const read: typeof readdir = (async (path: string, options: unknown) => {
      if (path.endsWith("gesperrt")) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return readdir(path, options as { withFileTypes: true });
    }) as typeof readdir;
    let r = await readInboxFolder({ db: t.db, speicher: t.speicher }, { directory, state, readDirectory: read });
    r = await readInboxFolder({ db: t.db, speicher: t.speicher }, { directory, state: r.state, readDirectory: read });
    expect(r.result).toMatchObject({ imported: 1, skippedFolders: [{ path: "gesperrt" }] });
    expect(r.result.skippedFolders[0]!.message).toContain("EACCES");
  });

  const tagsFor = async (filename: string) =>
    (
      await t.sql<{ name: string }[]>`select t.name from dokumente d join dokument_tags dt on dt.dokument_id = d.id
        join tags t on t.id = dt.tag_id where d.dateiname = ${filename} order by t.name`
    ).map((z) => z.name);

  it("setzt mit EINGANG_ORDNER_TAGS die Unterordner als Tags, legt fehlende an und nutzt vorhandene", async () => {
    await t.sql`insert into tags (name, farbe) values ('steuer', 'blau')`;
    await mkdir(join(directory, "Steuer", "2026"), { recursive: true });
    await writeFile(join(directory, "Steuer", "2026", "beleg-tag.pdf"), "%PDF-1.7\n% getaggt\n");
    await writeFile(join(directory, "oben-tag.pdf"), "%PDF-1.7\n% oben\n");
    await poll(undefined, true);
    expect(await poll(undefined, true)).toMatchObject({ imported: 2, failed: [], retry: [] });
    expect(await tagsFor("beleg-tag.pdf")).toEqual(["2026", "steuer"]);
    expect(await tagsFor("oben-tag.pdf")).toEqual([]);
    expect(await t.sql`select 1 from tags where lower(name) = 'steuer'`).toHaveLength(1);
    const [entry] = await t.sql<{ actor: string }[]>`
      select actor from audit_log where table_name = 'tags' and new_value ->> 'name' = '2026'`;
    // Im Unterordner nennt der Akteur seinen Pfad
    expect(entry!.actor).toBe("system:ordner:Steuer/2026");
    const [topLevelEntry] = await t.sql<{ actor: string }[]>`
      select actor from audit_log where table_name = 'dokumente' and new_value ->> 'dateiname' = 'oben-tag.pdf'`;
    expect(topLevelEntry!.actor).toBe("system:ordner");
  });

  it("setzt ohne die Einstellung keine Tags", async () => {
    await mkdir(join(directory, "Privat"), { recursive: true });
    await writeFile(join(directory, "Privat", "ohne-tag.pdf"), "%PDF-1.7\n% ohne\n");
    await poll();
    expect(await poll()).toMatchObject({ imported: 1 });
    expect(await tagsFor("ohne-tag.pdf")).toEqual([]);
    expect(await t.sql`select 1 from tags where name = 'Privat'`).toHaveLength(0);
  });

  it("nimmt jedes Teil einer geteilten Datei als eigenes Dokument auf", async () => {
    await writeFile(join(directory, "stapel.pdf"), "%PDF-1.7\n% Stapel\n");
    const split = async (bytes: Uint8Array, name: string) => [
      { bytes: bytes.slice(0, 5), dateiname: `${name}-1` },
      { bytes: bytes.slice(5), dateiname: `${name}-2` },
    ];
    await poll(split);
    expect(await poll(split)).toMatchObject({ imported: 2 });
    expect(await documents("stapel.pdf")).toHaveLength(0);
    expect(await documents("stapel.pdf-1")).toHaveLength(1);
    expect(await documents("stapel.pdf-2")).toHaveLength(1);
  });

  it("lässt die Datei liegen, wenn die Aufnahme scheitert, und versucht es später wieder", async () => {
    await writeFile(join(directory, "spaeter.pdf"), "%PDF-1.7\n% später\n");
    const fail = async () => {
      throw new Error("Datenbank nicht erreichbar");
    };
    await poll(fail);
    expect(await poll(fail)).toMatchObject({ imported: 0, retry: [{ path: "spaeter.pdf" }] });
    expect(await readdir(directory)).toEqual(["spaeter.pdf"]);
    await poll();
    expect(await poll()).toMatchObject({ imported: 1 });
  });
});
