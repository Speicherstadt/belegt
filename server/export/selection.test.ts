import { rm } from "node:fs/promises";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { exportSelectedDocuments, sanitizeNamePart, uniqueNames, zipDocumentName } from "./selection.ts";

describe("Namen im ZIP", () => {
  const base = { asn: 42, date: "2026-03-14", title: null, fileName: null, mimeType: "application/pdf" };

  it("setzt Archivnummer, Tag, Titel und die Endung des Originals zusammen", () => {
    expect(zipDocumentName({ ...base, title: "Rechnung Telekom", fileName: "scan_001.PDF" })).toBe(
      "ASN0042-2026-03-14-Rechnung Telekom.pdf",
    );
  });

  it("nimmt ohne Titel den Dateinamen und ohne Endung die zum Typ", () => {
    expect(zipDocumentName({ ...base, fileName: "brief" })).toBe("ASN0042-2026-03-14-brief.pdf");
    expect(zipDocumentName({ ...base, asn: 123456, mimeType: "image/jpeg" })).toBe("ASN123456-2026-03-14.jpg");
    expect(zipDocumentName({ ...base, mimeType: "application/x-unbekannt" })).toBe("ASN0042-2026-03-14");
  });

  it("lässt keine Pfadzeichen, Steuerzeichen oder Punkte am Rand stehen", () => {
    expect(sanitizeNamePart("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(sanitizeNamePart(' a:b*c?"d<e>f|g\\h\u0000 ')).toBe("a_b_c__d_e_f_g_h_");
    expect(sanitizeNamePart("..")).toBe("");
    expect(zipDocumentName({ ...base, title: "../geheim", fileName: "x.pdf" })).toBe("ASN0042-2026-03-14-_geheim.pdf");
    expect(sanitizeNamePart("x".repeat(300))).toHaveLength(100);
  });

  it("lässt keine Zeichen für die Schreibrichtung und kein halbes Zeichen stehen", () => {
    // Ein Anhang „Rechnung\u202Efdp.exe“ zeigte sich sonst als „Rechnungexe.pdf“
    expect(zipDocumentName({ ...base, fileName: "Rechnung\u202Efdp.exe" })).toBe("ASN0042-2026-03-14-Rechnung_fdp.exe");
    expect(sanitizeNamePart("a\u200Bb\u200Fc\u2066d\u2069e\uFEFFf")).toBe("a_b_c_d_e_f");
    expect(sanitizeNamePart(`${"x".repeat(99)}\u{1F600}y`)).toBe(`${"x".repeat(99)}\u{1F600}`);
  });

  it("nummeriert gleiche Namen ohne Rücksicht auf Groß- und Kleinschreibung", () => {
    expect(uniqueNames(["a.pdf", "A.pdf", "a.pdf", "b", "b"])).toEqual([
      "a.pdf",
      "A (2).pdf",
      "a (3).pdf",
      "b",
      "b (2)",
    ]);
  });
});

describe.skipIf(!testDatenbankUrl)("ZIP-Download gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let reader: string;
  let visible: { id: string; sha256: string };
  let outside: { id: string; sha256: string };
  let missingOriginal: { id: string; sha256: string };
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  async function upload(content: string, name: string) {
    const form = new FormData();
    form.append("datei", new File([new TextEncoder().encode(content)], name));
    return (await (await t.anfrage("/api/dokumente", { method: "POST", body: form }, owner)).json()) as {
      id: string;
      sha256: string;
      asn: number;
    };
  }

  const download = (cookie: string, ids: string[]) => t.anfrage(`/api/dokumente/zip?ids=${ids.join(",")}`, {}, cookie);
  const unzip = async (res: Response) => unzipSync(new Uint8Array(await res.arrayBuffer()));

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const tag = (await (await t.anfrage("/api/tags", json({ name: "Projekt" }), owner)).json()) as { id: string };
    visible = await upload("%PDF-1.7\n% drin\n", "drin.pdf");
    await t.anfrage(`/api/dokumente/${visible.id}/ordnung`, json({ tagsHinzu: [tag.id] }), owner);
    await t.anfrage(
      `/api/dokumente/${visible.id}/einordnung`,
      json({ art: "beleg", entstanden: "2026-03-14", titel: "Rechnung: März/April" }),
      owner,
    );
    outside = await upload("%PDF-1.7\n% draussen\n", "draussen.pdf");
    missingOriginal = await upload("nur Text, gleich weg\n", "weg.txt");
    await rm(t.speicher.pfad(missingOriginal.sha256));
    reader = await zugangAnlegen(t, owner, "leser@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: { tags: [tag.id] },
    });
  });
  afterAll(() => t?.aufraeumen());

  it("liefert die Originale unverändert unter lesbaren Namen in der gewählten Reihenfolge", async () => {
    const res = await download(owner, [outside.id, visible.id]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="belegt-\d{4}-\d{2}-\d{2}\.zip"$/);
    const zip = await unzip(res);
    const names = Object.keys(zip);
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^ASN\d{4}-\d{4}-\d{2}-\d{2}-draussen\.pdf$/);
    expect(names[1]).toMatch(/^ASN\d{4}-2026-03-14-Rechnung_ März_April\.pdf$/);
    expect(new TextDecoder().decode(zip[names[1]!])).toBe("%PDF-1.7\n% drin\n");
  });

  it("hält die gewählte Reihenfolge auch für IDs in Großbuchstaben und nimmt jedes Dokument einmal", async () => {
    for (const [first, second, name] of [
      [visible, outside, /Rechnung/],
      [outside, visible, /draussen/],
    ] as const) {
      const ids = [first.id.toUpperCase(), second.id.toUpperCase(), first.id];
      const names = Object.keys(await unzip(await download(owner, ids)));
      expect(names).toHaveLength(2);
      expect(names[0]).toMatch(name);
    }
  });

  it("nennt ein fehlendes Original in nicht-enthalten.txt, statt es still wegzulassen", async () => {
    const zip = await unzip(await download(owner, [visible.id, missingOriginal.id]));
    expect(Object.keys(zip)).toHaveLength(2);
    expect(new TextDecoder().decode(zip["nicht-enthalten.txt"])).toMatch(
      /^ASN\d{4}-\d{4}-\d{2}-\d{2}-weg\.txt: Datei fehlt oder wurde verändert\n$/,
    );
  });

  it("gibt Mitarbeitern nur, was in ihrem Sichtbereich liegt, ohne das andere zu erwähnen", async () => {
    const zip = await unzip(await download(reader, [visible.id, outside.id]));
    expect(Object.keys(zip)).toEqual([expect.stringMatching(/Rechnung/)]);
    expect((await download(reader, [outside.id])).status).toBe(404);
  });

  it("gibt dem Prüfer nur Dokumente seines Zeitraums", async () => {
    const auditor = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2026-03-01", bis: "2026-03-31" },
    });
    const zip = await unzip(await download(auditor, [visible.id, outside.id]));
    expect(Object.keys(zip)).toEqual([expect.stringMatching(/Rechnung/)]);
  });

  it("lehnt ungültige IDs und zu viele Dokumente ab", async () => {
    expect((await download(owner, [])).status).toBe(400);
    expect((await download(owner, ["kein-uuid"])).status).toBe(400);
    expect(
      (
        await download(
          owner,
          Array.from({ length: 201 }, () => crypto.randomUUID()),
        )
      ).status,
    ).toBe(400);
  });

  it("lehnt eine Auswahl über der Größengrenze ab, bevor etwas gelesen wird", async () => {
    const environment = { db: t.db, speicher: t.speicher };
    expect(await exportSelectedDocuments(environment, [visible.id, outside.id], undefined, { maxBytes: 20 })).toEqual({
      ok: false,
      reason: "tooLarge",
    });
    expect((await exportSelectedDocuments(environment, [visible.id], undefined, { maxBytes: 20 })).ok).toBe(true);
  });
});
