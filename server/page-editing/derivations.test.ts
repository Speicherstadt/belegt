import { createHash } from "node:crypto";
import { degrees, PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { zugangAnlegen as createAccess, tokenAnlegen as createToken } from "../test-zugaenge.ts";

// Dieselbe Datei nimmt Belegt nur einmal auf (server/dokumente/doppelt.ts); der Titel macht jedes PDF zu einem eigenen
let counter = 0;
async function pdf(pages: number) {
  const doc = await PDFDocument.create();
  doc.setTitle(`Test ${++counter}`);
  for (let i = 1; i <= pages; i++) doc.addPage([100 + i, 200]);
  return new Uint8Array(await doc.save());
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe.skipIf(!testDatabaseUrl)("Ableitungen gegen Postgres", { timeout: 30_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const requestAs = (path: string, init: RequestInit = {}, c = cookie) => t.anfrage(path, init, c);
  const post = (path: string, body: unknown, c = cookie) =>
    requestAs(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, c);
  const upload = async (bytes: Uint8Array, name: string) => {
    const f = new FormData();
    f.append("datei", new File([new Uint8Array(bytes)], name));
    return (await (await requestAs("/api/dokumente", { method: "POST", body: f })).json()) as {
      id: string;
      sha256: string;
    };
  };
  const file = async (id: string) =>
    new Uint8Array(await (await requestAs(`/api/dokumente/${id}/datei`)).arrayBuffer());
  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("dreht eine Seite als neues Dokument; das Original bleibt Byte für Byte", async () => {
    const bytes = await pdf(2);
    const original = await upload(bytes, "scan.pdf");
    const res = await post(`/api/dokumente/${original.id}/seiten`, {
      operation: "drehen",
      drehungen: [{ seite: 2, grad: 90 }],
    });
    expect(res.status).toBe(201);
    const { dokumente: documents } = (await res.json()) as {
      dokumente: { id: string; quelle: string; dateiname: string }[];
    };
    expect(documents).toHaveLength(1);
    const derived = documents[0]!;
    expect(derived).toMatchObject({ quelle: "abgeleitet", dateiname: "scan (gedreht).pdf" });
    const rotated = await PDFDocument.load(await file(derived.id));
    expect(rotated.getPages().map((s) => s.getRotation().angle)).toEqual([0, 90]);
    expect(await file(original.id)).toEqual(bytes);
    expect(sha(await file(original.id))).toBe(original.sha256);

    const sources = (await (await requestAs(`/api/dokumente/${derived.id}/ableitungen`)).json()) as {
      aus: { dokumentId: string; operation: string; parameter: unknown; akteur: string }[];
      daraus: unknown[];
    };
    expect(sources.aus).toMatchObject([
      {
        dokumentId: original.id,
        operation: "drehen",
        parameter: { drehungen: [{ seite: 2, grad: 90 }] },
        akteur: "nutzer:anna@example.org",
      },
    ]);
    expect(sources.daraus).toEqual([]);
    const derivatives = await (await requestAs(`/api/dokumente/${original.id}/ableitungen`)).json();
    expect(derivatives.daraus.map((v: { dokumentId: string }) => v.dokumentId)).toEqual([derived.id]);
    // Im Verlauf beider Dokumente, mit Richtung
    const history = async (id: string) =>
      (
        (await (await requestAs(`/api/dokumente/${id}/verlauf`)).json()).ereignisse as {
          tabelle: string;
          richtung?: string;
        }[]
      )
        .filter((e) => e.tabelle === "ableitungen")
        .map((e) => e.richtung);
    expect(await history(derived.id)).toEqual(["aus"]);
    expect(await history(original.id)).toEqual(["daraus"]);
    // Das neue Dokument liegt im Eingang
    const inbox = (await (await requestAs("/api/dokumente?gruppe=offen")).json()) as { id: string }[];
    expect(inbox.map((d) => d.id)).toContain(derived.id);
  });

  it("entfernt Seiten, teilt in zwei Dokumente und fügt in gewählter Reihenfolge zusammen", async () => {
    const a = await upload(await pdf(3), "a.pdf");
    const b = await upload(await pdf(1), "b.pdf");
    const removedPages = await (
      await post(`/api/dokumente/${a.id}/seiten`, { operation: "entfernen", seiten: [2] })
    ).json();
    expect((await PDFDocument.load(await file(removedPages.dokumente[0].id))).getPageCount()).toBe(2);

    const split = await (await post(`/api/dokumente/${a.id}/seiten`, { operation: "teilen", nach: 2 })).json();
    expect(split.dokumente.map((d: { dateiname: string }) => d.dateiname)).toEqual(["a-1.pdf", "a-2.pdf"]);
    const pageCount = async (id: string) => (await PDFDocument.load(await file(id))).getPageCount();
    expect([await pageCount(split.dokumente[0].id), await pageCount(split.dokumente[1].id)]).toEqual([2, 1]);

    const res = await post("/api/dokumente/zusammenfuegen", { ids: [b.id, a.id] });
    expect(res.status).toBe(201);
    const merged = await res.json();
    const pages = (await PDFDocument.load(await file(merged.id))).getPages().map((s) => Math.round(s.getWidth()));
    expect(pages).toEqual([101, 101, 102, 103]);
    const sources = (await (await requestAs(`/api/dokumente/${merged.id}/ableitungen`)).json()).aus as {
      dokumentId: string;
      position: number;
    }[];
    expect(sources.map((v) => [v.dokumentId, v.position])).toEqual([
      [b.id, 1],
      [a.id, 2],
    ]);
  });

  it("lehnt Ungültiges ab: keine PDFs, Seiten, die es nicht gibt, kaputte PDFs, doppelte IDs", async () => {
    const text = await upload(new TextEncoder().encode("nur Text"), "notiz.txt");
    const p = await upload(await pdf(2), "zwei.pdf");
    const invalidPdf = await upload(new TextEncoder().encode("%PDF-1.4\nkaputt"), "kaputt.pdf");
    expect((await post(`/api/dokumente/${text.id}/seiten`, { operation: "teilen", nach: 1 })).status).toBe(400);
    const outOfRange = await post(`/api/dokumente/${p.id}/seiten`, { operation: "entfernen", seiten: [5] });
    expect(outOfRange.status).toBe(400);
    expect((await outOfRange.json()).fehler).toMatch("Seite 5 gibt es nicht");
    expect((await post(`/api/dokumente/${p.id}/seiten`, { operation: "drehen", drehungen: [] })).status).toBe(400);
    expect((await post(`/api/dokumente/${invalidPdf.id}/seiten`, { operation: "teilen", nach: 1 })).status).toBe(422);
    expect((await post("/api/dokumente/zusammenfuegen", { ids: [p.id, p.id] })).status).toBe(400);
    expect((await post("/api/dokumente/zusammenfuegen", { ids: [p.id, text.id] })).status).toBe(400);
  });

  it("hält die Verknüpfung versiegelt: Ändern und Löschen lehnt Postgres ab, auch für andere Dokumente", async () => {
    const q = await upload(await pdf(2), "quelle.pdf");
    const r = await (await post(`/api/dokumente/${q.id}/seiten`, { operation: "teilen", nach: 1 })).json();
    const derived = r.dokumente[0].id as string;
    await expect(t.sql`update ableitungen set operation = 'drehen' where dokument_id = ${derived}`).rejects.toThrow(
      "darf nur ergänzt werden",
    );
    await expect(t.sql`delete from ableitungen where dokument_id = ${derived}`).rejects.toThrow(
      "darf nur ergänzt werden",
    );
    // Nur ein abgeleitetes Dokument bekommt eine Quelle
    await expect(
      t.sql`insert into ableitungen (dokument_id, quelle_id, operation, akteur) values (${q.id}, ${derived}, 'drehen', 'x')`,
    ).rejects.toThrow("Nur ein abgeleitetes Dokument");
    expect(await t.sql`select 1 from seals where table_name = 'ableitungen'`).not.toHaveLength(0);
    const findings = await (await requestAs("/api/pruefung")).json();
    expect(findings.ok).toBe(true);
  });

  it("leitet nichts aus einem gelöschten Dokument ab", async () => {
    const q = await upload(await pdf(2), "weg.pdf");
    await post(`/api/dokumente/${q.id}/einordnung`, { art: "frei", entstanden: "2026-01-02" });
    expect((await requestAs(`/api/dokumente/${q.id}/loeschung`, { method: "POST" })).status).toBe(201);
    expect((await post(`/api/dokumente/${q.id}/seiten`, { operation: "teilen", nach: 1 })).status).toBe(410);
  });

  it("lässt nur den Inhaber mit Sitzung bearbeiten; Prüfer sehen Ableitungen nur im Zeitraum", async () => {
    const q = await upload(await pdf(2), "rollen.pdf");
    await post(`/api/dokumente/${q.id}/einordnung`, { art: "beleg", entstanden: "2024-04-01" });
    const taxAdvisor = await createAccess(t, cookie, "stb@example.org", { rolle: "steuerberatung" });
    expect((await post(`/api/dokumente/${q.id}/seiten`, { operation: "teilen", nach: 1 }, taxAdvisor)).status).toBe(
      403,
    );
    const token = await createToken(t, cookie, "schreiben");
    const tokenResponse = await t.anfrage(`/api/dokumente/${q.id}/seiten`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ operation: "teilen", nach: 1 }),
    });
    expect(tokenResponse.status).toBe(403);

    const r = await (await post(`/api/dokumente/${q.id}/seiten`, { operation: "teilen", nach: 1 })).json();
    const derived = r.dokumente[0].id as string;
    const auditor = await createAccess(t, cookie, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
    });
    // Das neue Dokument ist nicht eingeordnet und liegt mit seinem Eingang (heute) außerhalb
    const scope = await (await t.anfrage(`/api/dokumente/${q.id}/ableitungen`, {}, auditor)).json();
    expect(scope.daraus).toEqual([]);
    expect((await t.anfrage(`/api/dokumente/${derived}/ableitungen`, {}, auditor)).status).toBe(404);
    await post(`/api/dokumente/${derived}/einordnung`, { art: "beleg", entstanden: "2024-04-01" });
    const after = await (await t.anfrage(`/api/dokumente/${q.id}/ableitungen`, {}, auditor)).json();
    expect(after.daraus.map((v: { dokumentId: string }) => v.dokumentId)).toEqual([derived]);
  });

  it("zeigt Seiten als Bilder und zählt sie", async () => {
    const doc = await PDFDocument.create();
    doc.addPage().setRotation(degrees(90));
    doc.addPage();
    const q = await upload(new Uint8Array(await doc.save()), "bilder.pdf");
    // A4 in pdf-lib: 595,28 × 841,89 pt; die erste Seite liegt gedreht quer
    expect(await (await requestAs(`/api/dokumente/${q.id}/seiten`)).json()).toEqual({
      anzahl: 2,
      groessen: [
        { breite: expect.closeTo(841.89, 1), hoehe: expect.closeTo(595.28, 1) },
        { breite: expect.closeTo(595.28, 1), hoehe: expect.closeTo(841.89, 1) },
      ],
    });
    const image = await requestAs(`/api/dokumente/${q.id}/seiten/2`);
    expect(image.status).toBe(200);
    // Eine leere Seite ist als PNG kleiner als als JPEG
    expect(image.headers.get("content-type")).toBe("image/png");
    expect((await requestAs(`/api/dokumente/${q.id}/seiten/3`)).status).toBe(404);
    expect((await requestAs(`/api/dokumente/${q.id}/seiten/abc`)).status).toBe(400);
  });

  it("rendert nur wenige Seiten zugleich; darüber 503 statt einer endlosen Schlange", async () => {
    const q = await upload(await pdf(1), "viele.pdf");
    // Die Aufträge laufen in einem Arbeitsprozess nacheinander; ohne Grenze je Person füllte einer die ganze Schlange
    const responses = await Promise.all(Array.from({ length: 80 }, () => requestAs(`/api/dokumente/${q.id}/seiten/1`)));
    const status = responses.map((r) => r.status);
    expect(status.filter((s) => s === 200).length).toBeGreaterThan(0);
    const rejected = responses.filter((r) => r.status === 503);
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected[0]!.headers.get("retry-after")).toBe("5");
    expect(status.every((s) => s === 200 || s === 503)).toBe(true);
  });
});
