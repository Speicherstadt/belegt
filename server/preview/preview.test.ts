import { strToU8, zipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dateityp as detectMimeType, ALTE_OFFICE_TYPEN as LEGACY_OFFICE_TYPES } from "../dokumente/dateityp.ts";
import { OFFICE_TYPEN as OFFICE_TYPES } from "../dokumente/office.ts";
import { testApp } from "../test-app.ts";
import { cfbDatei as makeCfb } from "../test-cfb.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { convertToPdf, type FetchRequest, generatePreviews, MAX_PREVIEW_BYTES } from "./preview.ts";

/** Eine alte Office-Datei mit ihrem Hauptstream unter der Wurzel */
// Mit inhalt eine eigene Datei: Dieselbe nimmt Belegt nur einmal auf (server/dokumente/doppelt.ts)
const cfb = (stream: string, content?: string) =>
  makeCfb([{ name: stream, typ: 2, ...(content ? { daten: strToU8(content) } : {}) }]);

const docx = (text = "Neu") =>
  zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8(`<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
  });

async function pdfWithText(text: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  page.drawText(text, { x: 50, y: 700, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  return new Uint8Array(await doc.save());
}

/** Ein Vorschau-Dienst, der festhält, was ankommt */
function previewService(respond: (name: string) => Response | Promise<Response>) {
  const requests: { url: string; name: string; size: number }[] = [];
  const fetchRequest: FetchRequest = async (url, init) => {
    if (url.endsWith("/health")) return respond("/health");
    const file = (init.body as FormData).get("files") as File;
    requests.push({ url, name: file.name, size: file.size });
    return respond(file.name);
  };
  return { requests, fetchRequest };
}

describe("Ansicht als PDF für Office-Dateien", () => {
  it("erkennt alte Word-, Excel- und PowerPoint-Dateien und RTF am Inhalt", () => {
    expect(detectMimeType(cfb("WordDocument"))).toBe(LEGACY_OFFICE_TYPES.doc);
    expect(detectMimeType(cfb("Workbook"))).toBe(LEGACY_OFFICE_TYPES.xls);
    expect(detectMimeType(cfb("PowerPoint Document"))).toBe(LEGACY_OFFICE_TYPES.ppt);
    expect(detectMimeType(strToU8("{\\rtf1\\ansi Hallo}"))).toBe(LEGACY_OFFICE_TYPES.rtf);
    // Eine Compound File ohne bekannten Hauptstream (etwa ein verschlüsseltes Office-Dokument) bleibt unbekannt
    expect(detectMimeType(cfb("EncryptedPackage"))).toBe("application/octet-stream");
  });

  it("schickt die Datei mit passender Endung an den Dienst und nimmt nur ein PDF zurück", async () => {
    const pdf = await pdfWithText("Ansicht");
    const d = previewService(() => new Response(pdf));
    expect(await convertToPdf(docx(), OFFICE_TYPES.docx, "http://vorschau:3000", d)).toEqual(new Uint8Array(pdf));
    await convertToPdf(cfb("WordDocument"), LEGACY_OFFICE_TYPES.doc, "http://vorschau:3000/", d);
    expect(d.requests.map((a) => [a.url, a.name])).toEqual([
      ["http://vorschau:3000/forms/libreoffice/convert", "dokument.docx"],
      ["http://vorschau:3000/forms/libreoffice/convert", "dokument.doc"],
    ]);

    await expect(
      convertToPdf(
        docx(),
        OFFICE_TYPES.docx,
        "http://v",
        previewService(() => new Response("<html>")),
      ),
    ).rejects.toThrow("kein PDF");
    await expect(
      convertToPdf(
        docx(),
        OFFICE_TYPES.docx,
        "http://v",
        previewService(() => new Response("kaputt", { status: 400 })),
      ),
    ).rejects.toThrow("Nicht umwandelbar (400)");
    const oversized = new Response(new Uint8Array(8), { headers: { "content-length": String(MAX_PREVIEW_BYTES + 1) } });
    await expect(
      convertToPdf(
        docx(),
        OFFICE_TYPES.docx,
        "http://v",
        previewService(() => oversized),
      ),
    ).rejects.toThrow("zu groß");
    await expect(convertToPdf(strToU8("x"), "text/plain", "http://v", d)).rejects.toThrow("Keine Ansicht");
  });

  it("hält eigenes Zeitlimit beim gesunden Dienst für einen Fehler der Datei, sonst für einen Ausfall", async () => {
    const timeoutResponse =
      (isHealthy: boolean): FetchRequest =>
      async (url) => {
        if (url.endsWith("/health")) return new Response("", { status: isHealthy ? 200 : 503 });
        throw new DOMException("Zeitlimit", "TimeoutError");
      };
    await expect(
      convertToPdf(docx(), OFFICE_TYPES.docx, "http://v", { fetchRequest: timeoutResponse(true) }),
    ).rejects.toThrow("Nicht umwandelbar (Zeitlimit)");
    await expect(
      convertToPdf(docx(), OFFICE_TYPES.docx, "http://v", { fetchRequest: timeoutResponse(false) }),
    ).rejects.toMatchObject({
      nichtErreichbar: true,
    });
  });
});

describe.skipIf(!testDatabaseUrl)("Ansichten gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const requestAs = (path: string, init: RequestInit = {}) => t.anfrage(path, init, cookie);
  const upload = async (bytes: Uint8Array, name: string) => {
    const f = new FormData();
    f.append("datei", new File([new Uint8Array(bytes)], name));
    return (await (await requestAs("/api/dokumente", { method: "POST", body: f })).json()) as {
      id: string;
      mimeType: string;
    };
  };
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("wartet, wenn der Dienst nicht da ist, und erzeugt dann Ansichten; Text alter Formate kommt in die Suche", async () => {
    // Einmal gebaut: fflate schreibt die Uhrzeit in das ZIP
    const original = docx();
    const newDocument = await upload(original, "angebot.docx");
    const legacyDocument = await upload(cfb("WordDocument", "altvertrag"), "altvertrag.doc");
    expect(legacyDocument.mimeType).toBe(LEGACY_OFFICE_TYPES.doc);
    await upload(await pdfWithText("schon ein PDF"), "rechnung.pdf");

    const unavailableService = previewService(() => new Response("", { status: 503 }));
    expect(
      await generatePreviews(t, "http://vorschau", { fetchRequest: unavailableService.fetchRequest }),
    ).toMatchObject({
      erzeugt: 0,
      fehler: 0,
      meldung: "Vorschau-Dienst antwortet 503",
    });
    expect(await (await requestAs(`/api/dokumente/${newDocument.id}/ansicht`)).status).toBe(404);

    const pdfs: Record<string, Uint8Array<ArrayBuffer>> = {
      "dokument.docx": await pdfWithText("Angebot als Ansicht"),
      "dokument.doc": await pdfWithText("Mietvertrag Lagerhalle Altbestand"),
    };
    const availableService = previewService((name) => new Response(pdfs[name]));
    expect(await generatePreviews(t, "http://vorschau", { fetchRequest: availableService.fetchRequest })).toEqual({
      erzeugt: 2,
      fehler: 0,
    });
    // Das PDF geht nicht an den Dienst, und ein zweiter Lauf fragt nichts mehr
    expect(availableService.requests.map((a) => a.name).sort()).toEqual(["dokument.doc", "dokument.docx"]);
    expect(await generatePreviews(t, "http://vorschau", { fetchRequest: availableService.fetchRequest })).toEqual({
      erzeugt: 0,
      fehler: 0,
    });

    expect((await (await requestAs(`/api/dokumente/${newDocument.id}`)).json()).ansicht).toBe(true);
    const res = await requestAs(`/api/dokumente/${newDocument.id}/ansicht`);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    // Als Download: Die Vorschau zeigt die Seiten als Bilder, das PDF öffnet der Browser nicht selbst
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''angebot%20%28Ansicht%29.pdf`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(pdfs["dokument.docx"]!));
    // Die Datei selbst bleibt das Original
    expect(new Uint8Array(await (await requestAs(`/api/dokumente/${newDocument.id}/datei`)).arrayBuffer())).toEqual(
      original,
    );

    const search = async (q: string) =>
      (await (await requestAs(`/api/dokumente?suche=${encodeURIComponent(q)}`)).json()).map(
        (d: { id: string }) => d.id,
      );
    expect(await search("Lagerhalle")).toEqual([legacyDocument.id]);
  });

  it("hält nichts fest, wenn die Warteschlange voll ist oder der Speicher kurz fehlt", async () => {
    const d = await upload(cfb("Workbook", "warten"), "warten.xls");
    const busyService = previewService(() => new Response("", { status: 429 }));
    expect(await generatePreviews(t, "http://vorschau", { fetchRequest: busyService.fetchRequest })).toMatchObject({
      erzeugt: 0,
      fehler: 0,
      meldung: "Vorschau-Dienst ausgelastet (429)",
    });
    const withoutStorage = { db: t.db, speicher: { ...t.speicher, laden: () => Promise.reject(new Error("S3 weg")) } };
    expect(
      await generatePreviews(withoutStorage, "http://vorschau", { fetchRequest: busyService.fetchRequest }),
    ).toMatchObject({
      erzeugt: 0,
      fehler: 0,
      meldung: "Speicher nicht erreichbar",
    });
    expect(await t.sql`select 1 from ansichten where dokument_id = ${d.id}`).toHaveLength(0);
    const pdf = await pdfWithText("Später umgewandelt");
    expect(
      await generatePreviews(t, "http://vorschau", {
        fetchRequest: previewService(() => new Response(pdf)).fetchRequest,
      }),
    ).toEqual({
      erzeugt: 1,
      fehler: 0,
    });
  });

  it("hält fest, was nicht umwandelbar ist, und fragt dafür nicht wieder", async () => {
    const invalid = await upload(cfb("PowerPoint Document", "kaputt"), "kaputt.ppt");
    const d = previewService(() => new Response("Fehler beim Umwandeln", { status: 400 }));
    expect(await generatePreviews(t, "http://vorschau", { fetchRequest: d.fetchRequest })).toEqual({
      erzeugt: 0,
      fehler: 1,
    });
    expect(await generatePreviews(t, "http://vorschau", { fetchRequest: d.fetchRequest })).toEqual({
      erzeugt: 0,
      fehler: 0,
    });
    expect((await (await requestAs(`/api/dokumente/${invalid.id}`)).json()).ansicht).toBe(false);
  });

  it("löscht die Ansicht mit dem Dokument", async () => {
    const d = await upload(cfb("Workbook", "liste"), "liste.xls");
    const pdf = await pdfWithText("Inventurliste Sägewerk");
    await generatePreviews(t, "http://vorschau", {
      fetchRequest: previewService(() => new Response(pdf)).fetchRequest,
    });
    expect((await requestAs(`/api/dokumente/${d.id}/ansicht`)).status).toBe(200);
    await requestAs(`/api/dokumente/${d.id}/einordnung`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ art: "frei", entstanden: "2026-01-02" }),
    });
    expect((await requestAs(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).status).toBe(201);
    expect((await requestAs(`/api/dokumente/${d.id}/ansicht`)).status).toBe(410);
    expect(await t.sql`select 1 from ansichten where dokument_id = ${d.id}`).toHaveLength(0);
    expect(await t.sql`select 1 from inhalte where dokument_id = ${d.id}`).toHaveLength(0);
    // Auch ein Worker, der gerade umwandelt, bringt sie nicht zurück
    await t.sql`insert into ansichten (dokument_id, pdf) values (${d.id}, ${Buffer.from(pdf)})`;
    expect(await t.sql`select 1 from ansichten where dokument_id = ${d.id}`).toHaveLength(0);
  });

  it("löscht Ansicht und Text auch, wenn der Worker sie gerade schreibt, während die Löschung bestätigt wird", async () => {
    const d = await upload(makeCfb([{ name: "Workbook", typ: 2, daten: strToU8("nebenläufig") }]), "liste2.xls");
    await requestAs(`/api/dokumente/${d.id}/einordnung`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ art: "frei", entstanden: "2026-01-02" }),
    });
    // Der Worker hat geschrieben, aber noch nicht abgeschlossen (READ COMMITTED: die Löschung sieht die Zeilen nicht)
    let finish = () => {};
    let markWritten = () => {};
    const written = new Promise<void>((r) => {
      markWritten = r;
    });
    const worker = t.sql.begin(async (tx) => {
      await tx`insert into ansichten (dokument_id, pdf) values (${d.id}, ${Buffer.from("%PDF-")})`;
      await tx`insert into inhalte (dokument_id, text) values (${d.id}, 'Inventur Sägewerk')`;
      markWritten();
      await new Promise<void>((r) => {
        finish = r;
      });
    });
    await written;
    const deletion = requestAs(`/api/dokumente/${d.id}/loeschung`, { method: "POST" });
    await new Promise((r) => setTimeout(r, 300));
    finish();
    await worker;
    expect((await deletion).status).toBe(201);
    expect(await t.sql`select 1 from ansichten where dokument_id = ${d.id}`).toHaveLength(0);
    expect(await t.sql`select 1 from inhalte where dokument_id = ${d.id}`).toHaveLength(0);
  });

  it("hält eine Datei fest, an der der Dienst sein Zeitlimit überschreitet, statt alle späteren aufzuhalten", async () => {
    // Gotenberg antwortet 503, wenn eine Umwandlung länger als --api-timeout dauert (pkg/modules/api/middlewares.go)
    const heavy = await upload(strToU8("{\\rtf1\\ansi Riesige Tabelle}"), "schwer.rtf");
    const light = await upload(docx("Leicht"), "leicht.docx");
    const pdf = await pdfWithText("Leicht");
    const d = previewService((name) =>
      name === "dokument.rtf" ? new Response("", { status: 503 }) : new Response(pdf),
    );
    for (let run = 0; run < 3; run++) await generatePreviews(t, "http://vorschau", { fetchRequest: d.fetchRequest });
    expect((await (await requestAs(`/api/dokumente/${light.id}`)).json()).ansicht).toBe(true);
    expect(await t.sql`select fehler from ansichten where dokument_id = ${heavy.id}`).toEqual([
      { fehler: "Nicht umwandelbar (503)" },
    ]);
    expect(d.requests.filter((a) => a.name === "dokument.rtf")).toHaveLength(1);
  });

  it("wartet weiter, wenn der Dienst 503 antwortet und auch sein Gesundheitscheck scheitert", async () => {
    const later = await upload(strToU8("{\\rtf1\\ansi Spaeter}"), "spaeter.rtf");
    const d = previewService(() => new Response("", { status: 503 }));
    expect(await generatePreviews(t, "http://vorschau", { fetchRequest: d.fetchRequest })).toMatchObject({
      erzeugt: 0,
    });
    expect(await t.sql`select 1 from ansichten where dokument_id = ${later.id}`).toHaveLength(0);
  });
});

/** Gegen den echten Dienst (in der CI ein Container mit Gotenberg) */
describe.skipIf(!process.env.VORSCHAU_TEST_URL)("Ansicht mit dem echten Vorschau-Dienst", () => {
  const url = process.env.VORSCHAU_TEST_URL ?? "";
  beforeAll(async () => {
    for (let i = 0; i < 60; i++) {
      if (
        await fetch(new URL("/health", url)).then(
          (r) => r.ok,
          () => false,
        )
      )
        return;
      await Bun.sleep(1000);
    }
  }, 70_000);

  const completeDocx = () =>
    zipSync({
      "[Content_Types].xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
      "_rels/.rels": strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
      "word/document.xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Wartungsvertrag Kesselanlage</w:t></w:r></w:p></w:body></w:document>',
      ),
    });

  it("wandelt Word und RTF in ein PDF mit demselben Text", async () => {
    const { lesen: readContent } = await import("../inhalt/inhalt.ts");
    const word = await convertToPdf(completeDocx(), OFFICE_TYPES.docx, url);
    expect((await readContent(word, "application/pdf")).text).toContain("Wartungsvertrag Kesselanlage");
    const rtf = await convertToPdf(strToU8("{\\rtf1\\ansi Inventur Holzlager}"), LEGACY_OFFICE_TYPES.rtf, url);
    expect((await readContent(rtf, "application/pdf")).text).toContain("Inventur Holzlager");
  }, 120_000);
});
