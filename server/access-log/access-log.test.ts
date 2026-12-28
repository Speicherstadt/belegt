import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { unzipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { weitergeben } from "../weitergabe/weitergabe.ts";
import { workflowsAusfuehren } from "../workflows/ausfuehren.ts";
import { deleteExpiredAccesses, NOT_LOGGED } from "./access-log.ts";

/*
 * Zugriffsprotokoll (docs/zugriffsprotokoll.md#zugriffsprotokoll): ausgeschaltet kein Eintrag, eingeschaltet je Weg und Dokument
 * genau einer, ohne Eintrag keine Datei.
 */
describe.skipIf(!testDatenbankUrl)("Zugriffsprotokoll gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let inhaber: string;
  let steuerberatung: string;
  let pruefer: string;
  let token: string;
  let a: string;
  let b: string;
  let mail: string;

  const json = (body: unknown, method = "POST"): RequestInit => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const hoch = async (name: string, inhalt: BlobPart = `%PDF-1.7\n% ${name}\n`) => {
    const f = new FormData();
    f.append("datei", new File([inhalt], name));
    const res = await t.anfrage("/api/dokumente", { method: "POST", body: f }, inhaber);
    return ((await res.json()) as { id: string }).id;
  };
  const schalten = (an: boolean, tage = 30, cookie = inhaber) =>
    t.anfrage("/api/zugriffsprotokoll", json({ an, tage }, "PUT"), cookie);
  /** Holt einen Pfad ganz ab, damit auch ein ZIP bis zum Ende läuft */
  const holen = async (pfad: string, cookie = inhaber, init: RequestInit = {}) => {
    const res = await t.anfrage(pfad, init, cookie);
    return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
  };
  const readZipNames = (bytes: Uint8Array) => Object.keys(unzipSync(bytes));
  const eintraege = () => t.sql<{ art: string; dokument_id: string; email: string | null; token: string | null }[]>`
    select z.art, z.dokument_id, u.email, k.name as token
      from zugriffe z left join "user" u on u.id = z.user_id left join api_tokens k on k.id = z.token_id order by z.id`;
  const mcp = (name: string, args: unknown) =>
    t.anfrage("/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });

  beforeAll(async () => {
    t = await testApp({ openWith: { name: "Büro", url: "https://office.example/?u={url}" } });
    inhaber = (await t.registrieren("anna@example.org")).cookie;
    a = await hoch("a.pdf");
    b = await hoch("b.pdf");
    const f = new FormData();
    f.append(
      "datei",
      new File(
        ["From: x@example.org\r\nTo: y@example.org\r\nSubject: Angebot\r\nMessage-ID: <m@x>\r\n\r\nHallo\r\n"],
        "m.eml",
      ),
    );
    mail = (await (await t.anfrage("/api/mails", { method: "POST", body: f }, inhaber)).json()).neu[0];
    await t.sql`insert into ansichten (dokument_id, pdf) values (${a}, 'x')`;
    await t.sql`insert into archivfassungen (dokument_id, pdf) values (${a}, 'x')`;
    steuerberatung = await zugangAnlegen(t, inhaber, "kanzlei@example.org", { rolle: "steuerberatung" });
    pruefer = await zugangAnlegen(t, inhaber, "amt@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2020-01-01", bis: "2099-12-31" },
    });
    token = await tokenAnlegen(t, inhaber, "lesen");
  });
  afterAll(() => t?.aufraeumen());
  beforeEach(async () => {
    await t.sql`delete from zugriffe`;
    await schalten(true);
  });

  it("protokolliert ausgeschaltet nichts; Ein- und Ausschalten und Frist stehen mit Person im Audit-Log", async () => {
    await schalten(false, 14);
    await holen(`/api/dokumente/${a}`);
    await holen(`/api/dokumente/${a}/datei`);
    await holen(`/api/dokumente/zip?ids=${a}`);
    expect(await eintraege()).toEqual([]);
    const log = await t.sql`select actor, new_value ->> 'an' as an, new_value ->> 'tage' as tage from audit_log
      where table_name = 'zugriffsprotokoll_einstellungen' order by seq desc limit 2`;
    expect([...log]).toEqual([
      { actor: "nutzer:anna@example.org", an: "false", tage: "14" },
      { actor: "nutzer:anna@example.org", an: "true", tage: "30" },
    ]);
  });

  it("ist nach der Migration aus", async () => {
    const [vorgabe] = await t.sql`select old_value, new_value ->> 'an' as an from audit_log
      where table_name = 'zugriffsprotokoll_einstellungen' order by seq limit 1`;
    expect(vorgabe).toMatchObject({ an: "false" });
  });

  it.each([
    ["Details", "", "geoeffnet"],
    ["Inhalt", "/inhalt", "geoeffnet"],
    ["Verlauf", "/verlauf", "geoeffnet"],
    ["Notizen", "/notizen", "geoeffnet"],
    ["Vorschläge zum Einordnen", "/vorschlag", "geoeffnet"],
    ["Nachweis", "/nachweis", "geoeffnet"],
    ["Nachweis als PDF", "/nachweis.pdf", "geoeffnet"],
    ["Original", "/datei", "original"],
    ["Ansicht", "/ansicht", "ansicht"],
    ["durchsuchbares PDF", "/archivfassung", "durchsuchbar"],
  ])("trägt %s genau einmal ein", async (_was, pfad, art) => {
    expect((await holen(`/api/dokumente/${a}${pfad}`)).status).toBe(200);
    expect(await eintraege()).toEqual([{ art, dokument_id: a, email: "anna@example.org", token: null }]);
  });

  it("trägt die Ansicht einer Mail ein", async () => {
    expect((await holen(`/api/dokumente/${mail}/mail`)).status).toBe(200);
    expect(await eintraege()).toMatchObject([{ art: "geoeffnet", dokument_id: mail }]);
  });

  it("macht aus allen Anfragen einer Dokumentseite einen Eintrag, auch gleichzeitig", async () => {
    await Promise.all(
      ["", "/inhalt", "/mail", "/verlauf", "/notizen", ""].map((p) => holen(`/api/dokumente/${mail}${p}`)),
    );
    expect(await eintraege()).toHaveLength(1);
    // Später ist es ein neues Öffnen
    await t.sql`insert into zugriffe (zeit, art, dokument_id, user_id)
      select zeit - interval '11 minutes', art, dokument_id, user_id from zugriffe`;
    await t.sql`delete from zugriffe where zeit > now() - interval '5 minutes'`;
    await holen(`/api/dokumente/${mail}`);
    expect(await eintraege()).toHaveLength(2);
  });

  it("zählt jeden Download einzeln, aber nicht HEAD, Vorschaubild, Listen und abgelehnte Zugriffe", async () => {
    await holen(`/api/dokumente/${a}/datei`);
    await holen(`/api/dokumente/${a}/datei`);
    expect(await eintraege()).toHaveLength(2);
    await t.sql`delete from zugriffe`;
    await holen(`/api/dokumente/${a}/datei`, inhaber, { method: "HEAD" });
    await holen(`/api/dokumente/${a}`, inhaber, { method: "HEAD" });
    await holen(`/api/dokumente/${a}/vorschaubild`);
    await holen("/api/dokumente");
    for (const pfad of ["", "/zustellungen", "/seiten/1", "/suche?q=x"])
      expect((await holen(`/api/dokumente/00000000-0000-4000-8000-000000000000${pfad}`)).status, pfad).toBe(404);
    expect((await holen(`/api/dokumente/${b}/ansicht`)).status).toBe(404);
    expect((await holen(`/api/dokumente/${a}`, "")).status).toBe(401);
    expect(await eintraege()).toEqual([]);
  });

  describe("mit einem PDF aus zwei Seiten", () => {
    let pdf: string;
    beforeAll(async () => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (const nr of [1, 2])
        doc.addPage([600, 800]).drawText(`Gehalt Seite ${nr}`, { x: 50, y: 700, size: 18, font });
      pdf = await hoch("seiten.pdf", new Uint8Array(await doc.save()));
    });

    it.each([
      ["das Bild einer Seite", "/seiten/1?breite=900"],
      ["den Text einer Seite", "/seiten/1/text"],
      ["die Suche im Dokument", "/suche?q=Gehalt"],
    ])("zählt %s direkt aufgerufen als Öffnen", async (_was, pfad) => {
      expect((await holen(`/api/dokumente/${pdf}${pfad}`, steuerberatung)).status).toBe(200);
      expect(await eintraege()).toMatchObject([{ art: "geoeffnet", dokument_id: pdf, email: "kanzlei@example.org" }]);
    });

    it("schreibt für die Seiten nach dem Öffnen nichts mehr", async () => {
      await holen(`/api/dokumente/${pdf}/seiten`);
      const neben = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
      const sperrt = await neben.reserve();
      try {
        // Lesen geht weiter, jeder Schreibversuch wartete auf diese Sperre
        await sperrt`begin`;
        await sperrt`lock table zugriffe in exclusive mode`;
        const seiten = ["1", "2", "1/text", "2/text"].map((p) => holen(`/api/dokumente/${pdf}/seiten/${p}`));
        const zuLang = new Promise<never>((_, nein) => setTimeout(() => nein(new Error("schreibt noch")), 10_000));
        const antworten = await Promise.race([Promise.all(seiten), zuLang]);
        expect(antworten.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      } finally {
        await sperrt`rollback`;
        sperrt.release();
        await neben.end();
      }
      expect(await eintraege()).toHaveLength(1);
    });
  });

  it("zählt ein Bild in der Vorschau als Öffnen, seinen Download einzeln", async () => {
    const png = await hoch(
      "foto.png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    await holen(`/api/dokumente/${png}`);
    await holen(`/api/dokumente/${png}/datei?ansicht=1`);
    expect(await eintraege()).toMatchObject([{ art: "geoeffnet", dokument_id: png }]);
    await holen(`/api/dokumente/${png}/datei`);
    // Ein PDF kommt auch mit ansicht=1 als Download
    await holen(`/api/dokumente/${a}/datei?ansicht=1`);
    expect((await eintraege()).map((e) => e.art)).toEqual(["geoeffnet", "original", "original"]);
  });

  it("wartet beim Eintragen nicht auf die Sperre des Audit-Logs: Lesen und Schreiben halten sich nicht auf", async () => {
    const neben = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
    const schreibt = await neben.reserve();
    try {
      await schreibt`begin`;
      await schreibt`select pg_advisory_xact_lock(hashtext('belegt.audit_chain'))`;
      const lesen = Promise.all([
        holen(`/api/dokumente/${a}`),
        holen(`/api/dokumente/${a}/datei`),
        holen(`/api/dokumente/zip?ids=${a},${b}`),
      ]);
      const zuLang = new Promise((_, nein) => setTimeout(() => nein(new Error("wartet auf die Sperre")), 10_000));
      await Promise.race([lesen, zuLang]);
      expect(await eintraege()).toHaveLength(4);
    } finally {
      await schreibt`rollback`;
      schreibt.release();
      await neben.end();
    }
  });

  it("trägt für einen Zugang ohne Sicht auf das Dokument nichts ein", async () => {
    const fremd = await zugangAnlegen(t, inhaber, "frueher@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2001-01-01", bis: "2001-12-31" },
    });
    expect((await holen(`/api/dokumente/${a}`, fremd)).status).toBe(404);
    expect((await holen(`/api/dokumente/${a}/datei`, fremd)).status).toBe(404);
    expect((await holen(`/api/dokumente/zip?ids=${a}`, fremd)).status).toBe(404);
    expect(await eintraege()).toEqual([]);
  });

  it("trägt je Dokument im ZIP und im Z3-Export einen Eintrag ein, auch für Prüfer und Steuerberatung", async () => {
    const zip = await holen(`/api/dokumente/zip?ids=${a},${b}`, steuerberatung);
    expect(readZipNames(zip.bytes)).toHaveLength(2);
    expect(await eintraege()).toEqual(
      [a, b].map((id) => ({ art: "zip", dokument_id: id, email: "kanzlei@example.org", token: null })),
    );
    await t.sql`delete from zugriffe`;
    const z3 = await holen("/api/export?von=2020-01-01&bis=2099-12-31", pruefer);
    expect(readZipNames(z3.bytes).filter((n) => n.startsWith("dokumente/")).length).toBeGreaterThanOrEqual(3);
    const zeilen = await eintraege();
    expect(zeilen.every((z) => z.art === "z3" && z.email === "amt@example.org")).toBe(true);
    const [{ n }] = (await t.sql`select count(*)::int as n from dokumente`) as unknown as [{ n: number }];
    expect(new Set(zeilen.map((z) => z.dokument_id)).size).toBe(n);
    expect(zeilen).toHaveLength(n);
  });

  it("lässt im ZIP aus, was nicht darin liegt", async () => {
    const fehlt = await hoch("fehlt.pdf");
    const [d] = await t.sql<{ sha256: string }[]>`select sha256 from dokumente where id = ${fehlt}`;
    await t.speicher.entfernen(d!.sha256);
    await holen(`/api/dokumente/zip?ids=${a},${fehlt}`);
    expect(await eintraege()).toMatchObject([{ art: "zip", dokument_id: a }]);
  });

  it("trägt beim Abbruch des Z3-Exports nichts ein, was nicht mehr darin liegt", async () => {
    const fehlt = await hoch("fehlt-im-export.pdf");
    const [d] = await t.sql<{ sha256: string }[]>`select sha256 from dokumente where id = ${fehlt}`;
    await t.speicher.entfernen(d!.sha256);
    const res = await t.anfrage("/api/export?von=2020-01-01&bis=2099-12-31", {}, inhaber);
    await expect(res.arrayBuffer()).rejects.toThrow();
    expect((await eintraege()).map((e) => e.dokument_id)).not.toContain(fehlt);
  });

  it("trägt Programme mit ihrem Token ein, über die Schnittstelle und über MCP", async () => {
    const kopf = { headers: { authorization: `Bearer ${token}` } };
    await holen(`/api/dokumente/${a}`, undefined, kopf);
    await holen(`/api/dokumente/${a}/datei`, undefined, kopf);
    expect(await eintraege()).toEqual([
      { art: "geoeffnet", dokument_id: a, email: null, token: "lesen" },
      { art: "original", dokument_id: a, email: null, token: "lesen" },
    ]);
    await t.sql`delete from zugriffe`;
    await (await mcp("dokumente_suchen", { suche: "a" })).text();
    await (await mcp("dokument_lesen", { id: "00000000-0000-4000-8000-000000000000" })).text();
    expect(await eintraege()).toEqual([]);
    for (const werkzeug of ["dokument_lesen", "dokument_text", "notizen_lesen"])
      expect((await (await mcp(werkzeug, { id: a })).json()).result.isError).toBeFalsy();
    expect(await eintraege()).toEqual([{ art: "mcp", dokument_id: a, email: null, token: "lesen" }]);
  });

  it("trägt „Öffnen mit …“ einmal ein, mit der Person, nicht noch einmal beim Abholen", async () => {
    const res = await t.anfrage(`/api/dokumente/${a}/freigabe`, { method: "POST" }, steuerberatung);
    const { url } = (await res.json()) as { url: string };
    const link = new URL(new URL(url).searchParams.get("u")!);
    expect((await t.anfrage(link.pathname)).status).toBe(200);
    expect((await t.anfrage(link.pathname)).status).toBe(200);
    expect(await eintraege()).toEqual([
      { art: "oeffnen_mit", dokument_id: a, email: "kanzlei@example.org", token: null },
    ]);
  });

  it("trägt die Weitergabe durch einen Workflow einmal ein, auch nach einem zweiten Versuch", async () => {
    const antworten = [500, 201];
    const server = createServer((req, res) => {
      req.resume().on("end", () => {
        res.writeHead(antworten.shift() ?? 201);
        res.end();
      });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const neu = await t.anfrage(
      "/api/workflows",
      json({
        name: "Buchhaltung",
        ausloeser: "eingang",
        bedingungen: { dateinameEnthaelt: "weiter" },
        aktionen: [{ art: "senden", url, dateifeld: "datei", felder: [] }],
      }),
      inhaber,
    );
    expect(neu.status, await neu.text()).toBe(201);
    const id = await hoch("weiter.pdf");
    await workflowsAusfuehren(t.db, { ocr: false });
    const lauf = () => weitergeben(t, { schluessel: t.schluessel, basisUrl: "https://belegt.example" });
    expect(await lauf()).toEqual({ gesendet: 0, fehler: 1 });
    await t.sql`update weitergaben set naechster_versuch = now() where stand = 'offen'`;
    expect(await lauf()).toEqual({ gesendet: 1, fehler: 0 });
    server.close();
    expect(await eintraege()).toEqual([{ art: "workflow", dokument_id: id, email: null, token: null }]);
    const liste = await (await t.anfrage(`/api/zugriffe?dokument=${id}`, {}, inhaber)).json();
    expect(liste.eintraege).toMatchObject([{ art: "workflow", wer: { art: "workflow", name: "Buchhaltung" } }]);
  });

  it("nennt eine Weitergabe ohne Antwort des Empfängers nicht gesendet", async () => {
    await t.anfrage(
      "/api/workflows",
      json({
        name: "Unerreichbar",
        ausloeser: "eingang",
        bedingungen: { dateinameEnthaelt: "unerreichbar" },
        aktionen: [{ art: "senden", url: "https://nie.example/x", dateifeld: "datei", felder: [] }],
      }),
      inhaber,
    );
    const id = await hoch("unerreichbar.pdf");
    await workflowsAusfuehren(t.db, { ocr: false });
    const lauf = (abfragen: () => Promise<Response>) =>
      weitergeben(t, { schluessel: t.schluessel, basisUrl: "https://belegt.example", abfragen });
    const liste = async () => (await (await t.anfrage(`/api/zugriffe?dokument=${id}`, {}, inhaber)).json()).eintraege;
    await lauf(() => Promise.reject(new Error("keine Verbindung")));
    expect(await liste()).toMatchObject([{ art: "workflow", ohneAntwort: true }]);
    await t.sql`update weitergaben set naechster_versuch = now() where stand = 'offen'`;
    await lauf(() => Promise.resolve(new Response(null, { status: 201 })));
    expect(await liste()).toMatchObject([{ art: "workflow", ohneAntwort: false }]);
    await holen(`/api/dokumente/${id}`);
    expect(await liste()).toMatchObject([{ art: "geoeffnet", ohneAntwort: false }, { art: "workflow" }]);
  });

  it("liefert nichts aus, wenn der Eintrag scheitert", async () => {
    await t.sql`alter table zugriffe rename to zugriffe_weg`;
    try {
      for (const pfad of [`/api/dokumente/${a}`, `/api/dokumente/${a}/datei`]) {
        const res = await t.anfrage(pfad, {}, inhaber);
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ fehler: NOT_LOGGED, code: "not_logged" });
        expect(res.headers.get("content-disposition")).toBeNull();
      }
      const link = await t.anfrage(`/api/dokumente/${a}/freigabe`, { method: "POST" }, inhaber);
      expect(link.status).toBe(503);
      expect(await link.text()).not.toContain("office.example");
      const text = await (await mcp("dokument_text", { id: a })).json();
      expect(text.result).toEqual({ isError: true, content: [{ type: "text", text: NOT_LOGGED }] });
      // Das ZIP trägt ein, was es gerade einpackt: Es bricht ab, statt ohne Eintrag weiterzumachen
      await expect((await t.anfrage(`/api/dokumente/zip?ids=${a}`, {}, inhaber)).arrayBuffer()).rejects.toThrow();
      // Der Z3-Export beginnt mit den Texten der Mails; ohne deren Einträge gibt es ihn nicht
      const z3 = await t.anfrage("/api/export?von=2020-01-01&bis=2099-12-31", {}, inhaber);
      expect([z3.status, z3.headers.get("content-disposition")]).toEqual([503, null]);
      // Was kein Zugriff ist, geht weiter
      expect((await holen("/api/dokumente")).status).toBe(200);
    } finally {
      await t.sql`alter table zugriffe_weg rename to zugriffe`;
    }
  });

  it("löscht nach der Frist und zeigt Abgelaufenes schon vorher nicht; die Kette bleibt gültig", async () => {
    await holen(`/api/dokumente/${a}`);
    await t.sql`insert into zugriffe (zeit, art, dokument_id, user_id)
      select zeit - interval '31 days', 'original', dokument_id, user_id from zugriffe`;
    const vorher = await t.sql`select seq from audit_chain`;
    const liste = async () => (await (await t.anfrage("/api/zugriffe", {}, inhaber)).json()) as { gesamt: number };
    expect((await liste()).gesamt).toBe(1);
    expect(await deleteExpiredAccesses(t.db)).toBe(1);
    expect(await eintraege()).toMatchObject([{ art: "geoeffnet" }]);
    // Weder Eintrag noch Löschung stehen im Audit-Log
    expect([...(await t.sql`select seq from audit_chain`)]).toEqual([...vorher]);
    expect([...(await t.sql`select 1 from audit_log where table_name = 'zugriffe'`)]).toEqual([]);
    // Auch ausgeschaltet läuft die Frist weiter
    await schalten(false, 1);
    await t.sql`insert into zugriffe (zeit, art, dokument_id, user_id)
      select zeit - interval '2 days', art, dokument_id, user_id from zugriffe`;
    expect(await deleteExpiredAccesses(t.db)).toBe(1);
    expect([...(await t.sql`select * from belegt_integrity_problems(100)`)]).toEqual([]);
  });

  it("löscht mit einer kürzeren Frist gleich beim Speichern; eine längere bringt nichts zurück", async () => {
    await holen(`/api/dokumente/${a}`);
    await t.sql`insert into zugriffe (zeit, art, dokument_id, user_id)
      select zeit - interval '20 days', 'original', dokument_id, user_id from zugriffe`;
    await schalten(true, 1);
    expect(await eintraege()).toMatchObject([{ art: "geoeffnet" }]);
    await schalten(true, 30);
    expect(await eintraege()).toHaveLength(1);
  });

  it("lässt sich ausschalten, auch wenn die Einträge nicht erreichbar sind", async () => {
    await t.sql`alter table zugriffe rename to zugriffe_weg`;
    try {
      expect((await schalten(false)).status).toBe(200);
      expect((await holen(`/api/dokumente/${a}/datei`)).status).toBe(200);
    } finally {
      await t.sql`alter table zugriffe_weg rename to zugriffe`;
    }
  });

  it("lässt einen Eintrag nicht ändern", async () => {
    await holen(`/api/dokumente/${a}`);
    await expect(t.sql`update zugriffe set art = 'original'`).rejects.toThrow(/nur ergänzt/);
  });

  it("zeigt Protokoll und Einstellung nur dem Inhaber mit seiner Sitzung", async () => {
    const kopf = { headers: { authorization: `Bearer ${token}` } };
    for (const pfad of ["/api/zugriffe", `/api/zugriffe?dokument=${a}`, "/api/zugriffsprotokoll"]) {
      expect((await holen(pfad)).status).toBe(200);
      expect((await holen(pfad, steuerberatung)).status).toBe(403);
      expect((await holen(pfad, pruefer)).status).toBe(403);
      expect((await holen(pfad, undefined, kopf)).status).toBe(403);
    }
    expect((await schalten(false, 30, steuerberatung)).status).toBe(403);
    expect((await t.anfrage("/api/zugriffsprotokoll", json({ an: true, tage: 0 }, "PUT"), inhaber)).status).toBe(400);
    expect((await t.anfrage("/api/zugriffsprotokoll", json({ an: true }, "PUT"), inhaber)).status).toBe(400);
  });

  it("filtert nach Person, Token und Zeitraum", async () => {
    await holen(`/api/dokumente/${a}`);
    await holen(`/api/dokumente/${b}`, steuerberatung);
    await holen(`/api/dokumente/${b}`, undefined, { headers: { authorization: `Bearer ${token}` } });
    const liste = async (q: string) => (await t.anfrage(`/api/zugriffe?${q}`, {}, inhaber)).json();
    const alle = await liste("");
    expect(alle.gesamt).toBe(3);
    expect(alle.eintraege[1]).toMatchObject({
      art: "geoeffnet",
      wer: { art: "person", name: "kanzlei@example.org" },
      dokument: { id: b, name: "b.pdf", geloescht: false },
    });
    expect(alle.wer.map((w: { name: string }) => w.name)).toEqual(["anna@example.org", "kanzlei@example.org", "lesen"]);
    const kanzlei = alle.eintraege[1].wer.id;
    expect((await liste(`wer=${kanzlei}`)).eintraege).toHaveLength(1);
    expect((await liste(`wer=${alle.eintraege[0].wer.id}`)).eintraege).toMatchObject([{ wer: { art: "token" } }]);
    expect((await liste("von=2000-01-01&bis=2000-12-31")).gesamt).toBe(0);
    const heute = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    expect((await liste(`von=${heute}&bis=${heute}`)).gesamt).toBe(3);
    for (const q of ["von=gestern", "von=0000-01-01", "bis=0000-12-31", "von=2026-02-30", "wer=%00"])
      expect((await t.anfrage(`/api/zugriffe?${q}`, {}, inhaber)).status, q).toBe(400);
    expect((await liste("von=0001-01-01&bis=9999-12-31")).gesamt).toBe(3);
  });

  it("speichert weder Adresse noch Suchbegriff noch Namen", async () => {
    const spalten = await t.sql`select column_name from information_schema.columns
      where table_name = 'zugriffe' order by ordinal_position`;
    expect(spalten.map((s) => s.column_name)).toEqual([
      "id",
      "zeit",
      "art",
      "dokument_id",
      "user_id",
      "token_id",
      "weitergabe_id",
    ]);
  });

  it("behält die Einträge bis zur Frist, wenn das Dokument gelöscht oder der Zugang entzogen wird", async () => {
    const weg = await hoch("weg.pdf");
    await t.anfrage(`/api/dokumente/${weg}/einordnung`, json({ art: "frei", entstanden: "2026-01-01" }), inhaber);
    const gast = await zugangAnlegen(t, inhaber, "gast@example.org", { rolle: "steuerberatung" });
    await holen(`/api/dokumente/${weg}/datei`, gast);
    expect((await t.anfrage(`/api/dokumente/${weg}/loeschung`, { method: "POST" }, inhaber)).status).toBe(201);
    const [g] = await t.sql<{ id: string }[]>`select id from "user" where email = 'gast@example.org'`;
    await t.anfrage(`/api/zugaenge/${g!.id}/entziehen`, { method: "POST" }, inhaber);
    const liste = await (await t.anfrage(`/api/zugriffe?dokument=${weg}`, {}, inhaber)).json();
    expect(liste.eintraege).toMatchObject([
      { art: "original", wer: { name: "gast@example.org", entzogen: true }, dokument: { geloescht: true } },
    ]);
  });

  it("sagt jeder angemeldeten Person, dass und wie lange protokolliert wird", async () => {
    const ich = async (cookie: string) => (await t.anfrage("/api/ich", {}, cookie)).json();
    expect(await ich(pruefer)).toMatchObject({ zugriffsprotokoll: { tage: 30 } });
    expect(await ich(steuerberatung)).toMatchObject({ zugriffsprotokoll: { tage: 30 } });
    await schalten(false);
    expect(await ich(pruefer)).not.toHaveProperty("zugriffsprotokoll");
  });

  it("nennt in der Verfahrensdokumentation, ob und wie lange protokolliert wird", async () => {
    const doku = async () => JSON.stringify(await (await t.anfrage("/api/verfahrensdoku", {}, inhaber)).json());
    expect(await doku()).toContain(
      "hält Belegt fest, wer ein Dokument öffnet, herunterlädt oder in ein Postfach zurücklegt; die Einträge löscht Belegt nach 30 Tagen",
    );
    const sicherung = "Die Sicherung durch den Backup-Container enthält diese Einträge nicht";
    expect(await doku()).toContain(sicherung);
    await schalten(false);
    expect(await doku()).toContain(sicherung);
    expect(await doku()).toContain("Wer ein Dokument nur öffnet oder herunterlädt, hält Belegt nicht fest");
  });
});
