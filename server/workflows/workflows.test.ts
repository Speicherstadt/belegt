import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aufnehmen } from "../dokumente/dokumente.ts";
import { inhalteErzeugen } from "../inhalt/inhalt.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { zustellen } from "../webhooks/webhooks.ts";
import { runWorkflows } from "./execute.ts";

describe.skipIf(!testDatenbankUrl)("Workflows gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let auditor: string;
  const request = (cookie: string, method: string, path: string, body?: unknown) =>
    t.anfrage(
      path,
      body === undefined
        ? { method: method }
        : { method: method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const upload = async (name: string, content = `Inhalt ${name}`) => {
    const f = new FormData();
    f.append("datei", new File([new TextEncoder().encode(content)], name));
    return (await (await t.anfrage("/api/dokumente", { method: "POST", body: f }, owner)).json()) as {
      id: string;
    };
  };
  const create = async (w: Record<string, unknown>) => {
    const res = await request(owner, "POST", "/api/workflows", w);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
    return (await res.json()) as { id: string; name: string };
  };
  const tag = async (name: string) =>
    ((await (await request(owner, "POST", "/api/tags", { name, farbe: "blau" })).json()) as { id: string }).id;
  const tagsFor = async (id: string) =>
    (
      await t.sql<{ name: string }[]>`
        select t.name from dokument_tags dt join tags t on t.id = dt.tag_id where dt.dokument_id = ${id} order by t.name`
    ).map((z) => z.name);
  const runsFor = async (documentId: string) =>
    t.sql<{ workflow_name: string; ergebnis: string; fehler: string | null }[]>`
      select workflow_name, ergebnis, fehler from workflow_laeufe where dokument_id = ${documentId} order by zeitpunkt, workflow_name`;
  const run = () => runWorkflows(t.db, { ocr: false });
  /** Alle bisherigen Workflows aus, damit jeder Test nur seine eigenen sieht */
  const disableAll = async () => {
    for (const w of (await (await request(owner, "GET", "/api/workflows")).json()) as { id: string }[])
      await request(owner, "POST", `/api/workflows/${w.id}/deaktivieren`);
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await zugangAnlegen(t, owner, "stb@example.org", { rolle: "steuerberatung" });
    auditor = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
    });
  });
  afterAll(() => t?.aufraeumen());

  it("nur der Inhaber legt an; die Steuerberatung liest, Prüfer und Programme nicht", async () => {
    const w = { name: "Rechte", ausloeser: "eingang", aktionen: [{ art: "webhook" }] };
    expect((await request(taxAdvisor, "POST", "/api/workflows", w)).status).toBe(403);
    expect((await request(auditor, "POST", "/api/workflows", w)).status).toBe(403);
    const created = await create(w);
    expect((await request(taxAdvisor, "GET", "/api/workflows")).status).toBe(200);
    expect((await request(auditor, "GET", "/api/workflows")).status).toBe(403);
    const token = await tokenAnlegen(t, owner, "schreiben");
    const withToken = await t.app.request("http://localhost:3000/api/workflows", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(withToken.status).toBe(403);
    expect((await request(owner, "POST", "/api/workflows", w)).status).toBe(409);
    expect((await request(owner, "DELETE", `/api/workflows/${created.id}`)).status).toBe(200);
    const log = await t.sql<{ action: string; actor: string }[]>`
      select action, actor from audit_log where table_name = 'workflows' and row_id = ${created.id} order by seq`;
    expect(log).toEqual([
      { action: "INSERT", actor: "nutzer:anna@example.org" },
      { action: "DELETE", actor: "nutzer:anna@example.org" },
    ]);
  });

  it("einordnen nur, wenn ausdrücklich gewählt: die Schnittstelle und Postgres lehnen sonst ab", async () => {
    const without = {
      name: "Heimlich",
      ausloeser: "eingang",
      aktionen: [{ art: "einordnen", als: "beleg", entstanden: "eingang" }],
    };
    expect((await request(owner, "POST", "/api/workflows", without)).status).toBe(400);
    await expect(
      t.sql`insert into workflows (name, ausloeser, aktionen)
            values ('SQL', 'eingang', ${JSON.stringify([{ art: "einordnen", als: "beleg", entstanden: "eingang" }])}::jsonb)`,
    ).rejects.toThrow(/workflows_einordnung_ausdruecklich/);
    await expect(
      t.sql`insert into workflows (name, ausloeser, aktionen)
            values ('SQL2', 'eingang', ${JSON.stringify([{ art: "einordnen", als: "beleg", ausdruecklich: "ja" }])}::jsonb)`,
    ).rejects.toThrow(/workflows_einordnung_ausdruecklich/);
    // Unbekannter Tag in einer Aktion
    const unknownTag = {
      name: "Unbekannt",
      ausloeser: "eingang",
      aktionen: [{ art: "tagsHinzu", tags: ["11111111-1111-4111-8111-111111111111"] }],
    };
    expect((await request(owner, "POST", "/api/workflows", unknownTag)).status).toBe(409);
  });

  it("Auslöser eingang: Bedingungen, jede Aktion, Akteur workflow:<Name>, und ein zweiter Lauf tut nichts", async () => {
    await disableAll();
    const electricity = await tag("Strom");
    const oldTag = await tag("Alt");
    const type = (
      (await (await request(owner, "POST", "/api/dokumenttypen", { name: "Rechnung", vorgabeArt: null })).json()) as {
        id: string;
      }
    ).id;
    const field = (
      (await (await request(owner, "POST", "/api/felder", { name: "Summe", typ: "betrag", optionen: [] })).json()) as {
        id: string;
      }
    ).id;
    const webhook = await request(owner, "POST", "/api/webhooks", {
      name: "wf",
      url: "https://empfang.example/wf",
      arten: ["dokument.workflow"],
    });
    expect(webhook.status).toBe(201);
    await create({
      name: "Strom",
      ausloeser: "eingang",
      bedingungen: { quellen: ["upload"], dateinameEnthaelt: "strom", mimeTyp: "text/*" },
      aktionen: [
        { art: "tagsHinzu", tags: [electricity, oldTag] },
        { art: "tagsWeg", tags: [oldTag] },
        { art: "dokumenttyp", dokumenttyp: type },
        { art: "feld", feldId: field, wert: "12,34" },
        { art: "notiz", text: "Vom Workflow" },
        { art: "webhook" },
        { art: "einordnen", als: "beleg", entstanden: "eingang", titel: "Strom", ausdruecklich: true },
      ],
    });
    const match = await upload("strom-november.txt");
    const other = await upload("gas-november.txt");
    expect(await run()).toMatchObject({ executed: 1, failed: 0 });

    expect(await tagsFor(match.id)).toEqual(["Strom"]);
    expect(await tagsFor(other.id)).toEqual([]);
    const [typZeile] = await t.sql`select dokumenttyp_id from dokument_dokumenttypen where dokument_id = ${match.id}`;
    expect(typZeile!.dokumenttyp_id).toBe(type);
    const [value] = await t.sql`select wert_zahl from feldwerte where dokument_id = ${match.id}`;
    expect(Number(value!.wert_zahl)).toBe(1234);
    const [notiz] = await t.sql`select text, erstellt_von from notizen where dokument_id = ${match.id}`;
    expect(notiz).toEqual({ text: "Vom Workflow", erstellt_von: "workflow:Strom" });
    const [einordnung] = await t.sql`select art, titel from einordnungen where dokument_id = ${match.id}`;
    expect(einordnung).toEqual({ art: "beleg", titel: "Strom" });
    const actors = await t.sql<{ table_name: string; actor: string }[]>`
      select distinct table_name, actor from audit_log
       where coalesce(new_value, old_value) ->> 'dokument_id' = ${match.id} and table_name <> 'workflow_laeufe'
         and table_name in ('dokument_tags', 'dokument_dokumenttypen', 'feldwerte', 'notizen', 'einordnungen')`;
    expect(actors.every((a) => a.actor === "workflow:Strom")).toBe(true);
    expect(new Set(actors.map((a) => a.table_name)).size).toBe(5);

    // Webhook-Ereignis mit dem Namen des Workflows
    const received: string[] = [];
    await zustellen(t.db, t.schluessel, async (_url, init) => {
      received.push(String(init.body));
      return new Response(null, { status: 200 });
    });
    expect(received.map((r) => JSON.parse(r))).toEqual([
      expect.objectContaining({ art: "dokument.workflow", dokumentId: match.id, workflow: "Strom" }),
    ]);

    expect(await runsFor(match.id)).toEqual([{ workflow_name: "Strom", ergebnis: "ausgefuehrt", fehler: null }]);
    expect(await runsFor(other.id)).toEqual([{ workflow_name: "Strom", ergebnis: "trifft_nicht", fehler: null }]);
    // Idempotent: nichts Neues
    const [vorher] = await t.sql<{ n: number }[]>`select count(*)::int as n from audit_log`;
    expect(await run()).toEqual({ executed: 0, failed: 0, waiting: 0 });
    const [nachher] = await t.sql<{ n: number }[]>`select count(*)::int as n from audit_log`;
    expect(nachher!.n).toBe(vorher!.n);
    // Läufe sind ein Protokoll: nur anhängen
    await expect(t.sql`update workflow_laeufe set ergebnis = 'trifft_nicht'`).rejects.toThrow(/nur anhängen/);
    await expect(t.sql`delete from workflow_laeufe`).rejects.toThrow(/nur anhängen/);
    const [kette] = await t.sql<{ n: number }[]>`select count(*)::int as n from belegt_integrity_problems(10)`;
    expect(kette!.n).toBe(0);

    // Die Verfahrensdokumentation führt den aktiven Workflow mit Auslöser, Bedingungen und Aktionen auf
    const documentation = (await (await request(owner, "GET", "/api/verfahrensdoku")).json()) as {
      abschnitte: { titel: string; absaetze: string[]; liste?: string[] }[];
    };
    const section = documentation.abschnitte.find((x) => x.titel.startsWith("3."))!;
    expect(section.absaetze.join(" ")).toContain("Ausnahme: Workflows");
    expect(section.liste).toContainEqual(
      expect.stringMatching(
        /^Workflow „Strom“: wenn ein Dokument aufgenommen wird und Quelle hochgeladen, Dateiname enthält „strom“, Dateityp text\/\*, dann Tag Strom, Alt hinzufügen; Tag Alt entfernen; Dokumenttyp „Rechnung“ setzen; Feld „Summe“ setzen; Notiz anlegen; Webhook-Ereignis dokument.workflow; ohne Bestätigung einordnen als Buchungsbeleg/,
      ),
    );
  });

  it("setzt einen Korrespondenten und prüft ihn als Bedingung", async () => {
    await disableAll();
    const k = (await (await request(owner, "POST", "/api/korrespondenten", { name: "Werkstatt" })).json()) as {
      id: string;
    };
    expect(
      (
        await request(owner, "POST", "/api/workflows", {
          name: "Unbekannt",
          ausloeser: "eingang",
          aktionen: [{ art: "korrespondent", korrespondent: "00000000-0000-4000-8000-000000000000" }],
        })
      ).status,
    ).toBe(409);
    await create({
      name: "Werkstatt setzen",
      ausloeser: "eingang",
      bedingungen: { korrespondent: "ohne", dateinameEnthaelt: "werkstatt" },
      aktionen: [{ art: "korrespondent", korrespondent: k.id }],
    });
    const marked = await tag("Auto");
    await create({
      name: "Auto taggen",
      ausloeser: "eingang",
      bedingungen: { korrespondent: k.id },
      aktionen: [{ art: "tagsHinzu", tags: [marked] }],
    });
    const d = await upload("werkstatt-rechnung.pdf");
    await run();
    const [z] = await t.sql`select korrespondent_id from dokument_korrespondenten where dokument_id = ${d.id}`;
    expect(z!.korrespondent_id).toBe(k.id);
    // Der zweite Workflow sieht, was der erste gesetzt hat
    expect(await tagsFor(d.id)).toEqual(["Auto"]);
    const [log] = await t.sql`select actor from audit_log where table_name = 'dokument_korrespondenten'
                               and new_value ->> 'dokument_id' = ${d.id}`;
    expect(log!.actor).toBe("workflow:Werkstatt setzen");
    const documentation = JSON.stringify(await (await request(owner, "GET", "/api/verfahrensdoku")).json());
    expect(documentation).toContain("Korrespondent keiner");
    expect(documentation).toContain("Korrespondent „Werkstatt“ setzen");
  });

  it("Auslöser eingeordnet, Reihenfolge und Anhalten", async () => {
    await disableAll();
    const first = await tag("Erst");
    const second = await tag("Zweit");
    const third = await tag("Dritt");
    await create({ name: "Eins", ausloeser: "eingeordnet", aktionen: [{ art: "tagsHinzu", tags: [first] }] });
    await create({
      name: "Zwei",
      ausloeser: "eingeordnet",
      bedingungen: { tags: [first] },
      aktionen: [{ art: "tagsHinzu", tags: [second] }],
      anhalten: true,
    });
    await create({ name: "Drei", ausloeser: "eingeordnet", aktionen: [{ art: "tagsHinzu", tags: [third] }] });
    const d = await upload("ordnen.txt");
    // Im Eingang greift kein Workflow mit Auslöser eingeordnet
    await run();
    expect(await runsFor(d.id)).toEqual([]);
    await request(owner, "POST", `/api/dokumente/${d.id}/einordnung`, { art: "frei", entstanden: "2026-01-01" });
    await run();
    // „Zwei“ sieht den Tag von „Eins“, weil der Reihe nach; „Drei“ hält „Zwei“ an
    expect(await tagsFor(d.id)).toEqual(["Erst", "Zweit"]);
    const results = Object.fromEntries((await runsFor(d.id)).map((l) => [l.workflow_name, l.ergebnis]));
    expect(results).toEqual({ Eins: "ausgefuehrt", Zwei: "ausgefuehrt", Drei: "angehalten" });
    // Eine zweite Einordnung löst nichts mehr aus: je Workflow und Dokument einmal
    await request(owner, "POST", `/api/dokumente/${d.id}/einordnung`, { art: "frei", entstanden: "2026-02-01" });
    expect(await run()).toEqual({ executed: 0, failed: 0, waiting: 0 });
  });

  it("ein Fehler rollt die Aktionen zurück und steht im Lauf; einordnen übergeht schon Eingeordnetes", async () => {
    await disableAll();
    const removed = await tag("Weg");
    await create({
      name: "Kaputt",
      ausloeser: "eingang",
      bedingungen: { dateinameEnthaelt: "kaputt" },
      aktionen: [
        { art: "notiz", text: "darf nicht bleiben" },
        { art: "tagsHinzu", tags: [removed] },
      ],
    });
    // Der Tag verschwindet nach dem Anlegen
    await request(owner, "DELETE", `/api/tags/${removed}`);
    const d = await upload("kaputt.txt");
    expect(await run()).toMatchObject({ executed: 0, failed: 1 });
    expect(await runsFor(d.id)).toEqual([{ workflow_name: "Kaputt", ergebnis: "fehler", fehler: "Unbekannter Tag" }]);
    expect(await t.sql`select 1 from notizen where dokument_id = ${d.id}`).toHaveLength(0);
    // Nicht in jedem Lauf wieder
    expect(await run()).toEqual({ executed: 0, failed: 0, waiting: 0 });
    const list = (await (await request(owner, "GET", "/api/workflows/laeufe")).json()) as {
      workflowName: string;
      ergebnis: string;
      fehler: string | null;
    }[];
    expect(list[0]).toMatchObject({ workflowName: "Kaputt", ergebnis: "fehler", fehler: "Unbekannter Tag" });
  });

  it("gelöschte Dokumente bearbeitet kein Workflow, auch nicht über den Trigger", async () => {
    await disableAll();
    const w = await create({ name: "Nach Löschung", ausloeser: "eingeordnet", aktionen: [{ art: "webhook" }] });
    const d = await upload("geloescht.txt");
    await request(owner, "POST", `/api/dokumente/${d.id}/einordnung`, { art: "frei", entstanden: "2026-01-01" });
    expect((await request(owner, "POST", `/api/dokumente/${d.id}/loeschung`)).status).toBe(201);
    expect(await run()).toEqual({ executed: 0, failed: 0, waiting: 0 });
    expect(await runsFor(d.id)).toEqual([]);
    await expect(
      t.sql`insert into workflow_laeufe (workflow_id, workflow_name, dokument_id, ausloeser, ergebnis)
            values (${w.id}, 'x', ${d.id}, 'eingeordnet', 'ausgefuehrt')`,
    ).rejects.toThrow(/gelöscht/);
  });

  it("Text: wartet, bis er gelesen ist; Postfach aus der Herkunft; ältere Dokumente nicht", async () => {
    await disableAll();
    const earlier = await upload("vor-dem-workflow.txt", "Stadtwerke");
    const utility = await tag("Stadtwerke");
    const office = await tag("Büro");
    await create({
      name: "Text",
      ausloeser: "eingang",
      bedingungen: { textEnthaelt: "stadtwerke" },
      aktionen: [{ art: "tagsHinzu", tags: [utility] }],
    });
    await create({
      name: "Postfach",
      ausloeser: "eingang",
      bedingungen: { postfach: "Büro" },
      aktionen: [{ art: "tagsHinzu", tags: [office] }],
    });
    const d = await upload("abrechnung.txt", "Stadtwerke Beispiel, Abrechnung");
    const fromMailbox = await aufnehmen(
      { db: t.db, speicher: t.speicher },
      {
        bytes: new TextEncoder().encode("aus dem Postfach"),
        dateiname: "post.bin",
        quelle: "mail",
        akteur: "system:imap:Büro",
      },
    );
    // Der Text ist noch nicht gelesen: das Ereignis wartet
    expect((await run()).waiting).toBeGreaterThanOrEqual(1);
    expect(await runsFor(d.id)).toEqual([]);
    await inhalteErzeugen({ db: t.db, speicher: t.speicher }, { ocr: false });
    await run();
    expect(await tagsFor(d.id)).toEqual(["Stadtwerke"]);
    expect(await tagsFor(fromMailbox.id)).toEqual(["Büro"]);
    expect(await runsFor(earlier.id)).toEqual([]);
  });
});
