import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { zugangAnlegen as createAccess } from "../test-zugaenge.ts";
import { workflowsAusfuehren as runWorkflows } from "../workflows/ausfuehren.ts";
import { type FetchRequest, isRetryableStatus, replacePlaceholders, sendPendingForwardings } from "./forwarding.ts";

/** Ein nachgebauter Empfänger: merkt sich jede Anfrage mit Kopfzeilen und Formular, antwortet nach antwort */
async function receiver(respond: (n: number) => Response = () => new Response("{}", { status: 201 })) {
  const requests: { headers: Headers; form: FormData; path: string }[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const t of req) chunks.push(t as Buffer);
    const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
    const form = await new Request("http://x", {
      method: "POST",
      headers: headers,
      body: Buffer.concat(chunks),
    }).formData();
    requests.push({ headers, form, path: req.url ?? "" });
    const r = respond(requests.length);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, requests, stop: () => server.close() };
}

describe("Platzhalter und Wiederholung", () => {
  const metadata = {
    id: "d1",
    asn: 42,
    filename: "rechnung.pdf",
    title: null,
    documentDate: "2026-10-01",
    receivedDate: "2026-10-02",
    retentionKind: "beleg",
    correspondent: "Stadtwerke",
    documentType: null,
    url: "https://belegt.example/dokumente/d1",
  };
  it("setzt die Angaben ein, ohne Titel den Dateinamen, und lässt Unbekanntes stehen", () => {
    expect(replacePlaceholders("ASN {asn}: {titel} vom {datum} ({korrespondent}) {unbekannt} {url}", metadata)).toBe(
      "ASN 42: rechnung.pdf vom 2026-10-01 (Stadtwerke) {unbekannt} https://belegt.example/dokumente/d1",
    );
  });
  it("versucht es bei Ausfällen wieder, nicht bei Weiterleitung oder Ablehnung", () => {
    expect([null, 408, 429, 500, 503].map(isRetryableStatus)).toEqual([true, true, true, true, true]);
    expect([301, 302, 400, 401, 403, 404, 409, 422].map(isRetryableStatus)).toEqual(Array(8).fill(false));
  });
});

describe.skipIf(!testDatabaseUrl)("Original an Adresse senden gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const requestAs = (cookie: string, path: string, init: RequestInit = {}) => t.anfrage(path, init, cookie);
  const upload = async (name: string, content = `Inhalt ${name}`) => {
    const f = new FormData();
    f.append("datei", new File([new TextEncoder().encode(content)], name));
    return (await (await requestAs(owner, "/api/dokumente", { method: "POST", body: f })).json()) as {
      id: string;
      asn: number;
    };
  };
  const workflow = async (name: string, sendAction: Record<string, unknown>) => {
    const res = await requestAs(
      owner,
      "/api/workflows",
      json({
        name,
        ausloeser: "eingang",
        bedingungen: { dateinameEnthaelt: name },
        aktionen: [{ art: "senden", ...sendAction }],
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { id: string; aktionen: unknown[] };
  };
  const run = async () => {
    await runWorkflows(t.db, { ocr: false });
    return sendPendingForwardings(t, { key: t.schluessel, baseUrl: "https://belegt.example" });
  };
  const forwardingsFor = async (id: string) =>
    (await (await requestAs(owner, `/api/dokumente/${id}/weitergaben`)).json()) as {
      stand: string;
      httpStatus: number | null;
      fehler: string | null;
      versuche: number;
      gesendetAm: string | null;
      ziel: string | null;
    }[];
  /** Den nächsten Versuch vorziehen, statt Minuten zu warten */
  const makeDue = () => t.sql`update weitergaben set naechster_versuch = now() where stand = 'offen'`;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("sendet an zwei Empfänger mit eigenem Dateifeld, eigener Kopfzeile und festen Feldern, jeden genau einmal", async () => {
    // Wie eine Buchhaltung mit Belege-API: Feld datei, Bearer-Token, Referenz auf das Dokument
    const accounting = await receiver();
    // Wie ein anderes Archiv: Feld document, „Token …“, erst ein Ausfall, dann angenommen
    const archive = await receiver((n) => new Response("", { status: n === 1 ? 503 : 200 }));
    await workflow("beleg-a", {
      url: `${accounting.url}/api/v1/belege`,
      dateifeld: "datei",
      kopfzeile: { name: "Authorization", wert: "Bearer hb_geheim_123" },
      felder: [
        { name: "externalSource", wert: "belegt" },
        { name: "externalId", wert: "{id}" },
        { name: "note", wert: "ASN {asn}: {titel} {url}" },
      ],
    });
    // Trifft dasselbe Dokument: beleg-a2.pdf enthält beide Namen
    await workflow("beleg-a2", {
      url: `${archive.url}/api/documents/post_document/`,
      dateifeld: "document",
      kopfzeile: { name: "Authorization", wert: "Token abc-geheim" },
      felder: [{ name: "title", wert: "{titel}" }],
    });
    const d = await upload("beleg-a2.pdf", "%PDF-1.7 Rechnung beleg-a");

    expect(await run()).toEqual({ sent: 1, failed: 1 });
    expect(accounting.requests).toHaveLength(1);
    const b = accounting.requests[0]!;
    expect(b.path).toBe("/api/v1/belege");
    expect(b.headers.get("authorization")).toBe("Bearer hb_geheim_123");
    expect(b.form.get("externalSource")).toBe("belegt");
    expect(b.form.get("externalId")).toBe(d.id);
    expect(b.form.get("note")).toBe(`ASN ${d.asn}: beleg-a2.pdf https://belegt.example/dokumente/${d.id}`);
    const file = b.form.get("datei") as File;
    expect(file.name).toBe("beleg-a2.pdf");
    expect(await file.text()).toBe("%PDF-1.7 Rechnung beleg-a");

    // Das Archiv antwortete 503: später noch einmal, dann angenommen
    let forwardings = await forwardingsFor(d.id);
    expect(forwardings.map((w) => [w.stand, w.httpStatus])).toEqual(
      expect.arrayContaining([
        ["gesendet", 201],
        ["offen", 503],
      ]),
    );
    expect(await run()).toEqual({ sent: 0, failed: 0 });
    await makeDue();
    expect(await run()).toEqual({ sent: 1, failed: 0 });
    const a = archive.requests.at(-1)!;
    expect(a.headers.get("authorization")).toBe("Token abc-geheim");
    expect(a.form.get("title")).toBe("beleg-a2.pdf");
    expect(await (a.form.get("document") as File).text()).toBe("%PDF-1.7 Rechnung beleg-a");
    forwardings = await forwardingsFor(d.id);
    expect(forwardings.every((w) => w.stand === "gesendet" && w.gesendetAm)).toBe(true);
    expect(forwardings.find((w) => w.httpStatus === 200)).toMatchObject({ versuche: 2, fehler: null });

    // Nichts zweimal: weitere Läufe senden nichts, und Postgres hält eine gesendete Weitergabe fest
    await makeDue();
    expect(await run()).toEqual({ sent: 0, failed: 0 });
    await expect(
      t.sql`update weitergaben set stand = 'offen', gesendet_am = null where dokument_id = ${d.id}`,
    ).rejects.toThrow(/schon gesendet/);
    expect(accounting.requests).toHaveLength(1);
    expect(archive.requests).toHaveLength(2);
    accounting.stop();
    archive.stop();
  });

  it("speichert den Wert der Kopfzeile nur verschlüsselt: nie in der Antwort, im Workflow oder im Audit-Log", async () => {
    const w = await workflow("geheim-b", {
      url: "http://127.0.0.1:9/belege",
      dateifeld: "datei",
      kopfzeile: { name: "X-Api-Key", wert: "sehr-geheimer-schluessel" },
    });
    expect(JSON.stringify(w)).not.toContain("sehr-geheimer-schluessel");
    expect(w.aktionen).toEqual([
      {
        art: "senden",
        url: "http://127.0.0.1:9/belege",
        dateifeld: "datei",
        kopfzeile: { name: "X-Api-Key", gesetzt: true },
        felder: [],
      },
    ]);
    expect(JSON.stringify(await (await requestAs(owner, "/api/workflows")).json())).not.toContain("sehr-geheimer");
    const im = await t.sql`select count(*)::int as n from audit_log where new_value::text like '%sehr-geheimer%'
                            or old_value::text like '%sehr-geheimer%'`;
    expect(im[0]!.n).toBe(0);
    const [g] = await t.sql`select ciphertext from workflow_geheimnisse where workflow_id = ${w.id}`;
    expect(Buffer.from(g!.ciphertext).toString("latin1")).not.toContain("sehr-geheimer");
  });

  it("lehnt Zugangsdaten in der Adresse, Kopfzeilen der Verbindung und eine Kopfzeile ohne Wert ab", async () => {
    for (const sendAction of [
      { url: "http://nutzer:pw@empfaenger.example/x", dateifeld: "datei" },
      { url: "ftp://empfaenger.example/x", dateifeld: "datei" },
      { url: "http://empfaenger.example/x", dateifeld: "datei", kopfzeile: { name: "Host", wert: "x" } },
      { url: "http://empfaenger.example/x", dateifeld: "datei", kopfzeile: { name: "Authorization" } },
      { url: "http://empfaenger.example/x", dateifeld: "da tei" },
    ]) {
      const res = await requestAs(
        owner,
        "/api/workflows",
        json({ name: `falsch-${Math.random()}`, ausloeser: "eingang", aktionen: [{ art: "senden", ...sendAction }] }),
      );
      expect(res.status, JSON.stringify(sendAction)).toBe(400);
    }
  });

  it("lehnt Zeilenumbrüche und Steuerzeichen im Wert der Kopfzeile ab, statt sie zu speichern", async () => {
    // Ein solcher Wert ließe sich nie senden (fetch: „invalid header value“) und wäre ein Versuch, Kopfzeilen einzuschleusen
    for (const value of ["Bearer a\r\nX-Evil: 1", "Bearer a\nb", "Bearer a\rb", "Bearer a\u0000b"]) {
      const res = await requestAs(
        owner,
        "/api/workflows",
        json({
          name: `kopf-${Math.random()}`,
          ausloeser: "eingang",
          bedingungen: { dateinameEnthaelt: "trifft-nie-zu" },
          aktionen: [
            {
              art: "senden",
              url: "http://empfaenger.example/x",
              dateifeld: "datei",
              kopfzeile: { name: "X-Api-Key", wert: value },
            },
          ],
        }),
      );
      expect(res.status, JSON.stringify(value)).toBe(400);
      expect(await res.text()).not.toContain("Bearer a");
    }
    expect(await t.sql`select 1 from workflows where name like 'kopf-%'`).toHaveLength(0);
  });

  it("folgt keiner Weiterleitung und gibt bei einer Ablehnung (4xx) sofort auf", async () => {
    const destination = await receiver();
    const redirect = await receiver(
      () => new Response(null, { status: 302, headers: { location: `${destination.url}/fremd` } }),
    );
    const rejection = await receiver(() => new Response("kaputt", { status: 400 }));
    await workflow("weiter-c", { url: redirect.url, dateifeld: "datei" });
    await workflow("ablehnung-c", { url: rejection.url, dateifeld: "datei" });
    const d1 = await upload("weiter-c.pdf");
    const d2 = await upload("ablehnung-c.pdf");
    await run();
    expect((await forwardingsFor(d1.id))[0]).toMatchObject({
      stand: "fehlgeschlagen",
      httpStatus: 302,
      fehler: "Weiterleitung (302), nicht gefolgt",
    });
    expect(destination.requests).toHaveLength(0);
    expect((await forwardingsFor(d2.id))[0]).toMatchObject({
      stand: "fehlgeschlagen",
      httpStatus: 400,
      fehler: "Antwort 400",
    });
    await makeDue();
    await run();
    expect(rejection.requests).toHaveLength(1);
    for (const e of [destination, redirect, rejection]) e.stop();
  });

  it("sendet ohne Antwort später wieder, gibt nach allen Versuchen auf und lässt Gelöschtes entfallen", async () => {
    await workflow("tot-d", { url: "http://127.0.0.1:9/nichts", dateifeld: "datei" });
    const d = await upload("tot-d.pdf");
    await run();
    let [w] = await forwardingsFor(d.id);
    expect(w).toMatchObject({ stand: "offen", httpStatus: null, versuche: 1 });
    for (let i = 0; i < 8; i++) {
      await makeDue();
      await run();
    }
    [w] = await forwardingsFor(d.id);
    expect(w).toMatchObject({ stand: "fehlgeschlagen", versuche: 9 });

    const e = await receiver();
    await workflow("weg-d", { url: e.url, dateifeld: "datei" });
    const deleted = await upload("weg-d.pdf");
    await runWorkflows(t.db, { ocr: false });
    await requestAs(owner, `/api/dokumente/${deleted.id}/einordnung`, json({ art: "frei", entstanden: "2026-11-01" }));
    await requestAs(owner, `/api/dokumente/${deleted.id}/loeschung`, { method: "POST" });
    await sendPendingForwardings(t, { key: t.schluessel, baseUrl: "https://belegt.example" });
    expect((await forwardingsFor(deleted.id))[0]).toMatchObject({ stand: "entfallen", fehler: "Dokument gelöscht" });
    expect(e.requests).toHaveLength(0);
    e.stop();
  });

  it("sendet nichts doppelt, wenn ein zweiter Worker läuft, während der erste auf langsame Antworten wartet", async () => {
    // Zehn Dokumente, jede Anfrage des ersten Workers dauert das volle Zeitlimit (60 s): Die Uhr der Datenbank rückt
    // dafür je Anfrage 60 s vor (naechster_versuch 60 s früher). Während jeder Anfrage läuft ein zweiter Worker.
    await workflow("parallel-e", {
      url: "http://parallel.example/belege",
      dateifeld: "datei",
      felder: [{ name: "id", wert: "{id}" }],
    });
    for (let i = 0; i < 10; i++) await upload(`parallel-e-${i}.pdf`);
    await runWorkflows(t.db, { ocr: false });
    const sent: string[] = [];
    const receive = (init: RequestInit) => {
      sent.push(String((init.body as FormData).get("id")));
      return new Response("{}", { status: 201 });
    };
    const secondWorker: FetchRequest = async (_url, init) => receive(init);
    const firstWorker: FetchRequest = async (_url, init) => {
      await t.sql`update weitergaben set naechster_versuch = naechster_versuch - interval '60 seconds'
                   where workflow_name = 'parallel-e' and stand = 'offen'`;
      await sendPendingForwardings(t, {
        key: t.schluessel,
        baseUrl: "https://belegt.example",
        fetchRequest: secondWorker,
      });
      return receive(init);
    };
    await sendPendingForwardings(t, {
      key: t.schluessel,
      baseUrl: "https://belegt.example",
      fetchRequest: firstWorker,
    });
    expect(sent).toHaveLength(10);
    expect(new Set(sent).size).toBe(10);
  });

  it("zeigt Weitergaben Inhaber und Steuerberatung, nicht Mitarbeitern", async () => {
    const d = await upload("sicht-e.pdf");
    const taxAdvisor = await createAccess(t, owner, "stb@example.org", { rolle: "steuerberatung" });
    const employee = await createAccess(t, owner, "max@example.org", {
      rolle: "mitarbeiter",
      recht: "bearbeiten",
      sichtbereich: {},
    });
    expect((await requestAs(taxAdvisor, `/api/dokumente/${d.id}/weitergaben`)).status).toBe(200);
    expect((await requestAs(employee, `/api/dokumente/${d.id}/weitergaben`)).status).toBe(403);
  });
});
