import { strToU8, zipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bildMasse as imageDimensions } from "../archivfassung/bildmasse.ts";
import { generatePreviews } from "../preview/preview.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { fotoPdf as photoPdf } from "../test-pdf.ts";
import { seitenbild as renderPage, seitenPng as renderPagePng } from "../test-seitenbild.ts";
import { zugangAnlegen as createAccess, tokenAnlegen as createToken } from "../test-zugaenge.ts";
import { imageToPdf, pageCount, renderFirstPage, renderThumbnail, thumbnailMimeType } from "./raster.ts";
import { generateThumbnails } from "./thumbnails.ts";

async function pdfWithText(text: string, pages = 1) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) doc.addPage().drawText(`${text} ${i}`, { x: 50, y: 700, size: 14, font });
  return new Uint8Array(await doc.save());
}

/** Ein PNG, gerastert aus einem PDF mit 50 dpi, damit der Test keine Bildbibliothek braucht */
const png = async (text: string) => renderPagePng(await pdfWithText(text), 413);

/** Breite und Höhe eines PNG oder JPEG aus seinem Kopf */
function dimensions(b: Uint8Array): { width: number; height: number } {
  const m = imageDimensions(b);
  if (!m) throw new Error("Weder PNG noch JPEG");
  return { width: m.breite, height: m.hoehe };
}

describe("Seiten als Bild", { timeout: 30_000 }, () => {
  it("rastert die erste Seite 300 px breit im Seitenverhältnis und zählt Seiten", async () => {
    const pdf = await pdfWithText("Rechnung", 3);
    const { width, height } = dimensions((await renderFirstPage(pdf)).bytes);
    expect(width).toBe(300);
    // A4 in pdf-lib: 595,28 × 841,89 pt
    expect(height).toBeGreaterThan(420);
    expect(height).toBeLessThan(430);
    expect(await pageCount(pdf)).toBe(3);
    await expect(pageCount(strToU8("kein pdf"))).rejects.toThrow();
  });

  it("rastert eine sehr lange Seite nur bis zum Vierfachen der Breite (Speicher)", async () => {
    // Eine Seite 100 × 14400 pt (577 Bytes PDF) wäre 300 px breit 43200 px hoch, für jedes Vorschaubild. Der Leser
    // schneidet nicht ab, deshalb wird die Seite schmaler gerastert: 1200 px hoch sind 8 px Breite
    const doc = await PDFDocument.create();
    doc.addPage([100, 14400]);
    const { width, height } = dimensions((await renderFirstPage(new Uint8Array(await doc.save()))).bytes);
    expect(width).toBe(8);
    expect(height).toBeLessThanOrEqual(1200);
  });

  it("verkleinert JPEG und PNG über ein PDF in Bildgröße", async () => {
    const image = await png("Quittung");
    const pdf = await PDFDocument.load(await imageToPdf(image, "image/png"));
    expect(pdf.getPageCount()).toBe(1);
    expect(dimensions(await renderThumbnail(image, "image/png")).width).toBe(300);
    // Ein Foto wird als JPEG gerastert; als hochgeladenes JPEG ergibt es wieder ein Bild mit 300 px
    const jpeg = (await renderPage(await photoPdf(), 400)).bytes;
    expect(thumbnailMimeType(jpeg)).toBe("image/jpeg");
    expect(dimensions(await renderThumbnail(jpeg, "image/jpeg")).width).toBe(300);
    await expect(renderThumbnail(strToU8("RIFF....WEBP"), "image/webp")).rejects.toThrow("Kein Vorschaubild");
  });
});

describe.skipIf(!testDatabaseUrl)("Vorschaubilder gegen Postgres", { timeout: 30_000 }, () => {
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
  const classify = (id: string, documentDate = "2026-01-02", retentionKind = "frei") =>
    requestAs(`/api/dokumente/${id}/einordnung`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ art: retentionKind, entstanden: documentDate }),
    });
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("erzeugt Bilder für PDF, PNG und Office mit Ansicht, keins für Mail und Text", async () => {
    const pdf = await upload(await pdfWithText("Rechnung", 3), "rechnung.pdf");
    const image = await upload(await png("Kassenbon"), "bon.png");
    const docx = await upload(
      zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w:document/>") }),
      "brief.docx",
    );
    const text = await upload(strToU8("nur Text"), "notiz.txt");
    const mail = await upload(strToU8("From: a@example.org\r\nSubject: Hallo\r\n\r\nText"), "mail.eml");

    // Office wartet auf seine Ansicht
    expect(await generateThumbnails(t)).toEqual({ erzeugt: 2, fehler: 0 });
    const preview = await pdfWithText("Ansicht des Briefs");
    await generatePreviews(t, "http://vorschau", { fetchRequest: async () => new Response(preview) });
    expect(await generateThumbnails(t)).toEqual({ erzeugt: 1, fehler: 0 });
    expect(await generateThumbnails(t)).toEqual({ erzeugt: 0, fehler: 0 });

    for (const d of [pdf, image, docx]) {
      const res = await requestAs(`/api/dokumente/${d.id}/vorschaubild`);
      expect(res.status).toBe(200);
      const bytes = new Uint8Array(await res.arrayBuffer());
      // Seiten mit wenig Text sind als PNG kleiner und exakt, Fotos und Scans als JPEG; der Kopf nennt, was es ist
      expect(res.headers.get("content-type")).toBe(thumbnailMimeType(bytes));
      expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(dimensions(bytes).width).toBe(300);
    }
    for (const d of [text, mail]) expect((await requestAs(`/api/dokumente/${d.id}/vorschaubild`)).status).toBe(404);

    const list = (await (await requestAs("/api/dokumente")).json()) as { id: string; vorschaubild: boolean }[];
    const hasThumbnail = Object.fromEntries(list.map((e) => [e.id, e.vorschaubild]));
    expect([
      hasThumbnail[pdf.id],
      hasThumbnail[image.id],
      hasThumbnail[docx.id],
      hasThumbnail[text.id],
      hasThumbnail[mail.id],
    ]).toEqual([true, true, true, false, false]);
    // Beim PDF und bei Office (über die Ansicht) zählt der Worker die Seiten mit, beim Bild nicht
    const pages = Object.fromEntries(
      ((await (await requestAs("/api/dokumente")).json()) as { id: string; seiten: number | null }[]).map((e) => [
        e.id,
        e.seiten,
      ]),
    );
    expect([pages[pdf.id], pages[docx.id], pages[image.id], pages[text.id]]).toEqual([3, 1, null, null]);
  });

  it("hält fest, was sich nicht rastern lässt, und wartet, wenn der Speicher fehlt", async () => {
    const invalid = await upload(strToU8("%PDF-1.4\nkaputt"), "kaputt.pdf");
    const withoutStorage = { db: t.db, speicher: { ...t.speicher, laden: () => Promise.reject(new Error("S3 weg")) } };
    expect(await generateThumbnails(withoutStorage)).toMatchObject({ meldung: "Speicher nicht erreichbar" });
    expect(await t.sql`select 1 from vorschaubilder where dokument_id = ${invalid.id}`).toHaveLength(0);
    expect(await generateThumbnails(t)).toEqual({ erzeugt: 0, fehler: 1 });
    expect(await generateThumbnails(t)).toEqual({ erzeugt: 0, fehler: 0 });
    expect((await requestAs(`/api/dokumente/${invalid.id}/vorschaubild`)).status).toBe(404);
  });

  it("löscht das Vorschaubild mit dem Dokument und lässt keins nachkommen", async () => {
    const d = await upload(await pdfWithText("Weg damit"), "weg.pdf");
    await generateThumbnails(t);
    expect((await requestAs(`/api/dokumente/${d.id}/vorschaubild`)).status).toBe(200);
    await classify(d.id);
    expect((await requestAs(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).status).toBe(201);
    expect((await requestAs(`/api/dokumente/${d.id}/vorschaubild`)).status).toBe(410);
    expect(await t.sql`select 1 from vorschaubilder where dokument_id = ${d.id}`).toHaveLength(0);
    await t.sql`insert into vorschaubilder (dokument_id, bild) values (${d.id}, ${Buffer.from("x")})`;
    expect(await t.sql`select 1 from vorschaubilder where dokument_id = ${d.id}`).toHaveLength(0);
    expect(await generateThumbnails(t)).toEqual({ erzeugt: 0, fehler: 0 });
  });

  it("löscht das Vorschaubild auch, wenn der Worker es gerade schreibt, während die Löschung bestätigt wird", async () => {
    const d = await upload(await pdfWithText("Nebenläufig"), "nebenlaeufig.pdf");
    await classify(d.id);
    let finish = () => {};
    let markWritten = () => {};
    const written = new Promise<void>((r) => {
      markWritten = r;
    });
    const worker = t.sql.begin(async (tx) => {
      await tx`insert into vorschaubilder (dokument_id, bild) values (${d.id}, ${Buffer.from("jpeg")})`;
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
    expect(await t.sql`select 1 from vorschaubilder where dokument_id = ${d.id}`).toHaveLength(0);
  });

  it("zeigt Prüfern nur Bilder ihres Zeitraums und Tokens mit dem Recht lesen", async () => {
    const inside = await upload(await pdfWithText("Drin"), "drin.pdf");
    const outside = await upload(await pdfWithText("Draußen"), "draussen.pdf");
    await classify(inside.id, "2024-03-01", "beleg");
    await classify(outside.id, "2021-03-01", "beleg");
    await generateThumbnails(t);
    const auditor = await createAccess(t, cookie, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
    });
    expect((await t.anfrage(`/api/dokumente/${inside.id}/vorschaubild`, {}, auditor)).status).toBe(200);
    expect((await t.anfrage(`/api/dokumente/${outside.id}/vorschaubild`, {}, auditor)).status).toBe(404);
    const token = await createToken(t, cookie, "lesen");
    const res = await t.anfrage(`/api/dokumente/${inside.id}/vorschaubild`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
  });
});
