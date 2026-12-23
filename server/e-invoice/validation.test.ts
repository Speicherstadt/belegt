import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inhalteErzeugen as generateContent } from "../inhalt/inhalt.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { type FetchRequest, parseReport, validateInvoices, validateRemotely } from "./validation.ts";

/*
 * Testdateien in fixtures/: valid-xrechnung.xml und invalid-xrechnung.xml hat Belegt selbst geschrieben (erfundene
 * Firmen, die ungültige mit falschem Gesamtbetrag, BR-CO-15); bericht-*.xml sind Prüfberichte des KoSIT-Validators 1.6.3
 * mit der Konfiguration XRechnung 3.0.2 vom 2026-08-31 dazu (und zu <foo/>), gekürzt um die Erklärung als HTML.
 */
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/** Nachgebauter Validator: annehmbar, wenn die Rechnung nicht die ungültige ist */
const validator =
  (respond?: (xml: string) => Response): FetchRequest =>
  async (_url, init) => {
    const xml = String(init.body);
    if (respond) return respond(xml);
    return xml.includes("129.00")
      ? new Response(fixture("invalid-report.xml"), { status: 406 })
      : new Response(fixture("valid-report.xml"), { status: 200 });
  };

describe("Prüfbericht des KoSIT-Validators", () => {
  it("liest eine gültige Rechnung mit Szenario und ohne Fehler", () => {
    expect(parseReport(fixture("valid-report.xml"))).toEqual({
      gueltig: true,
      szenario: "EN16931 XRechnung (UBL Invoice)",
      fehler: 0,
      warnungen: 0,
      meldungen: [],
    });
  });

  it("liest Fehler mit Code und Text, Informationen fallen weg", () => {
    const p = parseReport(fixture("invalid-report.xml"))!;
    expect(p).toMatchObject({ gueltig: false, szenario: "EN16931 XRechnung (UBL Invoice)", fehler: 2, warnungen: 0 });
    expect(p.meldungen.map((m) => m.code)).toEqual(["BR-CO-15", "BR-CO-16"]);
    expect(p.meldungen[0]!.text).toMatch(/^\[BR-CO-15\]-Invoice total amount with VAT/);
  });

  it("meldet ein XML ohne passendes Szenario als ungültig", () => {
    expect(parseReport(fixture("report-without-scenario.xml"))).toMatchObject({
      gueltig: false,
      szenario: null,
      fehler: 1,
      meldungen: [{ stufe: "fehler", text: expect.stringContaining("Kein passendes Prüfszenario") }],
    });
  });

  it("nennt keinen Bericht, wenn die Antwort keiner ist", () => {
    expect(parseReport("<html>Proxy-Fehler</html>")).toBeNull();
    expect(parseReport("kein XML <")).toBeNull();
  });

  it("hält höchstens 20 Meldungen mit je 300 Zeichen fest", () => {
    const many = Array.from(
      { length: 30 },
      (_, i) => `<rep:message level="error" code="R${i}">${"x".repeat(400)}</rep:message>`,
    ).join("");
    const p = parseReport(
      `<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1"><rep:scenarioMatched><rep:validationStepResult>${many}</rep:validationStepResult></rep:scenarioMatched><rep:assessment><rep:reject/></rep:assessment></rep:report>`,
    )!;
    expect(p.fehler).toBe(30);
    expect(p.meldungen).toHaveLength(20);
    expect(p.meldungen[0]!.text).toHaveLength(300);
  });

  it("hält Ausfälle des Dienstes für vorübergehend, ein unlesbares XML für einen Befund", async () => {
    const xml = fixture("valid-xrechnung.xml");
    for (const respond of [
      () => new Response("ausgelastet", { status: 503 }),
      () => new Response("zu viele", { status: 429 }),
      () => new Response("<html/>", { status: 200 }),
      () => {
        throw new Error("ECONNREFUSED");
      },
    ])
      await expect(validateRemotely(xml, "http://v", { fetchRequest: validator(respond) })).rejects.toMatchObject({
        serviceUnavailable: true,
      });
    expect(
      await validateRemotely(xml, "http://v", { fetchRequest: validator(() => new Response("", { status: 422 })) }),
    ).toMatchObject({ gueltig: false, fehler: 1 });
  });

  it("liest eine übergroße Antwort des Validators nicht ganz ein", async () => {
    // Ein gültiger Bericht, aufgebläht auf 100 MB: ohne Grenze läge er ganz im Speicher und gälte als Ergebnis
    const report = fixture("valid-report.xml").replace(
      "<rep:report",
      `<!--${" ".repeat(100 * 1024 * 1024)}--><rep:report`,
    );
    let read = 0;
    const oversized = () => {
      const bytes = new TextEncoder().encode(report);
      return new Response(
        new ReadableStream({
          pull(c) {
            if (read >= bytes.length) return c.close();
            c.enqueue(bytes.subarray(read, read + 1024 * 1024));
            read += 1024 * 1024;
          },
        }),
        { status: 200 },
      );
    };
    await expect(validateRemotely("<x/>", "http://v", { fetchRequest: validator(oversized) })).rejects.toThrow(
      /zu groß/,
    );
    expect(read).toBeLessThanOrEqual(40 * 1024 * 1024);
  });

  it("schickt das XML als application/xml und folgt keiner Weiterleitung", async () => {
    let sent: RequestInit | undefined;
    await validateRemotely("<x/>", "http://validator:8080", {
      fetchRequest: async (_u, init) => {
        sent = init;
        return new Response(fixture("valid-report.xml"));
      },
    });
    expect(sent).toMatchObject({ method: "POST", body: "<x/>", redirect: "manual" });
    expect(new Headers(sent!.headers).get("content-type")).toBe("application/xml");
  });
});

describe.skipIf(!testDatabaseUrl)("E-Rechnungen prüfen gegen Postgres", { timeout: 30_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const requestAs = (path: string, init: RequestInit = {}) => t.anfrage(path, init, cookie);
  const upload = async (content: Uint8Array | string, name: string) => {
    const f = new FormData();
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    f.append("datei", new File([new Uint8Array(bytes)], name));
    return (await (await requestAs("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
  };
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("prüft XRechnung und ZUGFeRD erst nach dem Lesen, hält das Ergebnis fest und filtert die ungültigen", async () => {
    const valid = await upload(fixture("valid-xrechnung.xml"), "gut.xml");
    const invalidInvoice = await upload(fixture("invalid-xrechnung.xml"), "schlecht.xml");
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await pdf.attach(
      new TextEncoder().encode(fixture("invalid-xrechnung.xml").replace("2026-0815", "Z-1")),
      "xrechnung.xml",
      {
        mimeType: "text/xml",
      },
    );
    const zugferd = await upload(new Uint8Array(await pdf.save()), "zugferd.pdf");
    const nonInvoice = await upload("nur Text, keine Rechnung", "notiz.txt");

    // Noch nicht gelesen: nichts zu prüfen
    expect(await validateInvoices(t, "http://v", { fetchRequest: validator() })).toEqual({ geprueft: 0, ungueltig: 0 });
    await generateContent(t);
    expect(await validateInvoices(t, "http://v", { fetchRequest: validator() })).toEqual({ geprueft: 3, ungueltig: 2 });
    expect(await validateInvoices(t, "http://v", { fetchRequest: validator() })).toEqual({ geprueft: 0, ungueltig: 0 });

    const check = async (id: string) => (await (await requestAs(`/api/dokumente/${id}/inhalt`)).json()).pruefung;
    expect(await check(valid.id)).toMatchObject({
      gueltig: true,
      fehler: 0,
      szenario: "EN16931 XRechnung (UBL Invoice)",
    });
    expect(await check(invalidInvoice.id)).toMatchObject({
      gueltig: false,
      fehler: 2,
      meldungen: [{ stufe: "fehler", code: "BR-CO-15" }, { code: "BR-CO-16" }],
    });
    expect(await check(zugferd.id)).toMatchObject({ gueltig: false });
    expect(await check(nonInvoice.id)).toBeNull();

    const list = await (await requestAs("/api/dokumente?gruppe=erechnung_ungueltig")).json();
    expect(list.map((d: { id: string }) => d.id).sort()).toEqual([invalidInvoice.id, zugferd.id].sort());
  });

  it("versucht es bei einem Ausfall des Dienstes später wieder, ohne etwas festzuhalten", async () => {
    const d = await upload(fixture("valid-xrechnung.xml").replace("2026-0815", "später"), "spaeter.xml");
    await generateContent(t);
    const unavailableValidator = validator(() => new Response("", { status: 502 }));
    expect(await validateInvoices(t, "http://v", { fetchRequest: unavailableValidator })).toMatchObject({
      geprueft: 0,
      meldung: "Validator antwortet 502",
    });
    expect(await t.sql`select 1 from erechnung_pruefungen where dokument_id = ${d.id}`).toHaveLength(0);
    expect(await validateInvoices(t, "http://v", { fetchRequest: validator() })).toMatchObject({ geprueft: 1 });
  });

  it("hält eine Datei, an der der gesunde Validator scheitert (500), fest, statt alle späteren aufzuhalten", async () => {
    // Der Validator antwortet 500 bei einer Ausnahme während der Prüfung (CheckHandler.java, „Internal error“): Das kann
    // an der Datei liegen. Ist er dabei gesund, stünde sie sonst in jedem Lauf vorn und keine spätere würde geprüft.
    const invalidXml = await upload(fixture("valid-xrechnung.xml").replace("2026-0815", "kaputt"), "kaputt.xml");
    const next = await upload(fixture("valid-xrechnung.xml").replace("2026-0815", "danach"), "danach.xml");
    await generateContent(t);
    const fetchRequest: FetchRequest = async (url, init) => {
      if (url.endsWith("/server/health")) return new Response("<health/>", { status: 200 });
      if (String(init.body).includes("kaputt")) return new Response("Internal error: x", { status: 500 });
      return validator()(url, init);
    };
    for (let i = 0; i < 3; i++) await validateInvoices(t, "http://v", { fetchRequest });
    expect(await t.sql`select 1 from erechnung_pruefungen where dokument_id = ${next.id}`).toHaveLength(1);
    expect((await (await requestAs(`/api/dokumente/${invalidXml.id}/inhalt`)).json()).pruefung).toMatchObject({
      gueltig: false,
      meldungen: [{ stufe: "fehler", text: "Der Validator konnte die Datei nicht prüfen (500)" }],
    });

    // Ist er dagegen krank, bleibt es vorübergehend: nichts festhalten
    const later = await upload(fixture("valid-xrechnung.xml").replace("2026-0815", "kaputt-2"), "kaputt2.xml");
    await generateContent(t);
    const unhealthy: FetchRequest = async (url, init) =>
      url.endsWith("/server/health") ? new Response("", { status: 503 }) : fetchRequest(url, init);
    expect(await validateInvoices(t, "http://v", { fetchRequest: unhealthy })).toMatchObject({ geprueft: 0 });
    expect(await t.sql`select 1 from erechnung_pruefungen where dokument_id = ${later.id}`).toHaveLength(0);
  });

  it("entfernt die Prüfung mit der bestätigten Löschung, und danach kommt keine mehr hinein", async () => {
    const d = await upload(fixture("valid-xrechnung.xml").replace("2026-0815", "weg"), "weg.xml");
    await generateContent(t);
    await validateInvoices(t, "http://v", { fetchRequest: validator() });
    await requestAs(`/api/dokumente/${d.id}/einordnung`, json({ art: "frei", entstanden: "2026-11-01" }));
    expect((await requestAs(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).status).toBe(201);
    expect(await t.sql`select 1 from erechnung_pruefungen where dokument_id = ${d.id}`).toHaveLength(0);
    await t.sql`insert into erechnung_pruefungen (dokument_id, gueltig, fehler, warnungen) values (${d.id}, true, 0, 0)`;
    expect(await t.sql`select 1 from erechnung_pruefungen where dokument_id = ${d.id}`).toHaveLength(0);
  });
});

/** Mit dem echten Validator (CI: Dienst aus deploy/validator), sonst übersprungen */
describe.skipIf(!process.env.VALIDATOR_TEST_URL)("Prüfung mit dem echten KoSIT-Validator", () => {
  const url = process.env.VALIDATOR_TEST_URL ?? "";
  it("nimmt die gültige XRechnung an und lehnt die ungültige mit BR-CO-15 ab", async () => {
    expect(await validateRemotely(fixture("valid-xrechnung.xml"), url)).toMatchObject({
      gueltig: true,
      fehler: 0,
      szenario: "EN16931 XRechnung (UBL Invoice)",
    });
    const p = await validateRemotely(fixture("invalid-xrechnung.xml"), url);
    expect(p.gueltig).toBe(false);
    expect(p.meldungen.map((m) => m.code)).toContain("BR-CO-15");
  });
});
