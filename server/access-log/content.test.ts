import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUDIT_BLOCK, selectAuditLog } from "../export/z3-audit.ts";
import { asLegacyMail } from "../mail/test-mail-text.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { NOT_LOGGED } from "./access-log.ts";
import { ROUTE_RULES } from "./routes.ts";

/*
 * Inhalt, der nicht als Datei hinausgeht: die Tabellen des Z3-Exports und die Antworten schreibender Aufrufe
 * (docs/zugriffsprotokoll.md#zugriffsprotokoll). Auch dafür gibt es einen Eintrag, und ohne ihn nichts.
 */
describe.skipIf(!testDatenbankUrl)("Zugriffsprotokoll: Inhalt ohne Datei", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let advisor: string;
  let token: string;
  const EVERYTHING = "/api/export?von=2020-01-01&bis=2099-12-31";

  const json = (body: unknown, method = "POST", headers = {}): RequestInit => ({
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const upload = async (path: string, content: string, name: string) => {
    const form = new FormData();
    form.append("datei", new File([content], name));
    return (await t.anfrage(path, { method: "POST", body: form }, owner)).json();
  };
  const addMail = async (name: string): Promise<string> =>
    (
      await upload(
        "/api/mails",
        `From: a@example.org\r\nTo: b@example.org\r\nSubject: ${name}\r\nMessage-ID: <${name}@example.org>\r\nDate: Mon, 1 Jun 2026 10:00:00 +0200\r\n\r\nGeheimtext-${name}`,
        `${name}.eml`,
      )
    ).neu[0];
  const addFile = async (name: string): Promise<string> =>
    (await upload("/api/dokumente", `%PDF-1.7\n% ${name}\n`, name)).id;
  const create = async (path: string, body: unknown): Promise<string> =>
    (await (await t.anfrage(path, json(body), owner)).json()).id;
  const callTool = async (name: string, args: unknown) =>
    (
      await t.anfrage(
        "/api/mcp",
        json({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, "POST", {
          authorization: `Bearer ${token}`,
          accept: "application/json, text/event-stream",
        }),
      )
    ).text();
  const accesses = async () =>
    (await t.sql`select art, dokument_id from zugriffe order by id`).map((z) => `${z.art}:${z.dokument_id}`);
  const withoutLog = async (run: () => Promise<void>) => {
    await t.sql`alter table zugriffe rename to zugriffe_weg`;
    try {
      await run();
    } finally {
      await t.sql`alter table zugriffe_weg rename to zugriffe`;
    }
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    advisor = await zugangAnlegen(t, owner, "kanzlei@example.org", { rolle: "steuerberatung" });
    token = await tokenAnlegen(t, owner, "schreiben");
  });
  afterAll(() => t?.aufraeumen());
  beforeEach(async () => {
    await t.anfrage("/api/zugriffsprotokoll", json({ an: true, tage: 30 }, "PUT"), owner);
    await t.sql`delete from zugriffe`;
  });

  describe("Z3-Export", () => {
    it("gibt ohne Einträge nichts heraus und trägt dann auch keinen Teil ein", async () => {
      const ids = [await addMail("eins"), await addMail("zwei")];
      await t.sql`create function test_nein() returns trigger language plpgsql as 'begin raise exception ''nein''; end'`;
      await t.sql.unsafe(
        `create trigger test_nein before insert on zugriffe for each row when (new.dokument_id = '${ids[1]}') execute function test_nein()`,
      );
      try {
        const res = await t.anfrage(EVERYTHING, {}, advisor);
        expect([res.status, res.headers.get("content-disposition")]).toEqual([503, null]);
        expect(await res.json()).toEqual({ fehler: NOT_LOGGED, code: "not_logged" });
        expect(await accesses()).toEqual([]);
      } finally {
        await t.sql`drop trigger test_nein on zugriffe`;
      }
    });

    // Kommen während des Exports Einträge dazu, stünden sie sonst hinter dem Prüfwert, der sie nicht deckt
    it("nimmt ins Protokoll nur, was der Prüfwert deckt", async () => {
      const id = await addMail("pruefwert");
      const range = { von: "2000-01-01", bis: "2099-12-31" };
      const [last] = await t.sql`select max(seq)::int as n from audit_log`;
      for (const onlyPeriodDocuments of [false, true]) {
        const seqs = async (until: number) =>
          (await selectAuditLog(t.db, range, { until, onlyPeriodDocuments })).flatMap((b) => b.seqs);
        const all = await seqs(last!.n);
        expect(all.length, id).toBeGreaterThan(3);
        expect(await seqs(all.at(-3)!)).toEqual(all.slice(0, -2));
      }
    });

    it.each(["Export", "ZIP"])("HEAD liefert nichts und trägt nichts ein (%s)", async (which) => {
      const id = await addMail(`head-${which}`);
      const path = which === "ZIP" ? `/api/dokumente/zip?ids=${id}` : EVERYTHING;
      const res = await t.anfrage(path, { method: "HEAD" }, owner);
      expect([res.status, await res.text()]).toEqual([200, ""]);
      // Ein Strom, den niemand liest, trüge erst danach ein
      await new Promise((r) => setTimeout(r, 300));
      expect(await accesses()).toEqual([]);
    });

    it("trägt eine Mail ein, die im Protokoll steht, obwohl ihr Dokument nicht im Zeitraum liegt", async () => {
      const fresh = await addMail("alt");
      const legacy = await asLegacyMail(t.sql, () => addMail("bestand"));
      const classified = { art: "geschaeftsbrief", entstanden: "2015-03-01" };
      for (const id of [fresh, legacy])
        expect((await t.anfrage(`/api/dokumente/${id}/einordnung`, json(classified), owner)).status).toBe(201);
      const today = new Date().toISOString().slice(0, 10);
      const res = await t.anfrage(`/api/export?von=${today}&bis=${today}`, {}, advisor);
      const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
      const log = strFromU8(zip["protokoll.csv"]!);
      // Den Text enthält nur der Eintrag einer Mail aus dem Bestand, der einer neuen ihren Kopf und die Prüfsumme
      expect(log).toContain("Geheimtext-bestand");
      expect(log).not.toContain("Geheimtext-alt");
      for (const id of [fresh, legacy]) {
        expect(Object.keys(zip).filter((n) => n.includes(id))).toEqual([]);
        expect(log.split("\r\n").some((line) => line.includes(";mails;") && line.includes(id))).toBe(true);
        expect((await accesses()).filter((e) => e === `z3:${id}`)).toHaveLength(1);
      }
    });

    it("trägt Feldwerte im Protokoll ein, auch von einem Dokument außerhalb des Zeitraums", async () => {
      const id = await addFile("feld-alt.pdf");
      const field = await create("/api/felder", { name: "Nummer", typ: "text" });
      await t.anfrage(`/api/dokumente/${id}/einordnung`, json({ art: "beleg", entstanden: "2015-03-01" }), owner);
      await t.anfrage(`/api/dokumente/${id}/ordnung`, json({ felder: [{ feldId: field, wert: "F-4711" }] }), owner);
      await t.sql`delete from zugriffe`;
      const today = new Date().toISOString().slice(0, 10);
      const res = await t.anfrage(`/api/export?von=${today}&bis=${today}`, {}, advisor);
      expect(strFromU8(unzipSync(new Uint8Array(await res.arrayBuffer()))["protokoll.csv"]!)).toContain("F-4711");
      expect(await accesses()).toContain(`z3:${id}`);
    });

    it("hat die Mails eingetragen, bevor der erste Text beim Empfänger ist, auch wenn der abbricht", async () => {
      const id = await addMail("abbruch");
      const file = await addFile("nach-den-tabellen.pdf");
      const reader = (await t.anfrage(EVERYTHING, {}, advisor)).body!.getReader();
      expect(await accesses()).toContain(`z3:${id}`);
      // Von einer Datei ohne Text in den Tabellen ist noch nichts hinausgegangen
      expect(await accesses()).not.toContain(`z3:${file}`);
      await reader.cancel().catch(() => {});
    });

    it("liest das Protokoll in Blöcken, vollständig und mit richtiger Prüfsumme, und trägt jedes Dokument einmal ein", async () => {
      await addMail("block");
      await t.sql`select set_config('belegt.actor', 'test', false)`;
      await t.sql`insert into tags (name, farbe) select 'Block ' || n, 'blau' from generate_series(1, ${AUDIT_BLOCK * 2}) n`;
      const [{ n }] = (await t.sql`select count(*)::int as n from audit_log`) as unknown as [{ n: number }];
      const zip = unzipSync(new Uint8Array(await (await t.anfrage(EVERYTHING, {}, advisor)).arrayBuffer()));
      const log = zip["protokoll.csv"]!;
      const numbers = strFromU8(log)
        .split("\r\n")
        .slice(1, -1)
        .map((row) => Number(row.split(";")[0]));
      expect(numbers).toHaveLength(n);
      expect(numbers).toEqual([...numbers].sort((x, y) => x - y));
      const sum = createHash("sha256").update(log).digest("hex");
      expect(strFromU8(zip["pruefsummen.sha256"]!)).toContain(`${sum}  protokoll.csv`);
      const entries = await accesses();
      expect(new Set(entries).size).toBe(entries.length);
    });
  });

  describe("Antworten schreibender Aufrufe", () => {
    it.each(["HTTP", "MCP"])("zählt die Ordnung als Öffnen, auch ohne wirkliche Änderung (%s)", async (via) => {
      const id = await addFile(`ordnung-${via}.pdf`);
      const field = await create("/api/felder", { name: `Gehalt ${via}`, typ: "text" });
      const tag = await create("/api/tags", { name: `Unbenutzt ${via}`, farbe: "blau" });
      await t.anfrage(`/api/dokumente/${id}/ordnung`, json({ felder: [{ feldId: field, wert: "4711 Euro" }] }), owner);
      await t.sql`delete from zugriffe`;
      const organize = async () =>
        via === "MCP"
          ? callTool("dokument_ordnen", { id, tagsWeg: [tag] })
          : (await t.anfrage(`/api/dokumente/${id}/ordnung`, json({ tagsWeg: [tag] }), owner)).text();
      expect(await organize()).toContain("4711 Euro");
      expect(await accesses()).toEqual([`${via === "MCP" ? "mcp" : "geoeffnet"}:${id}`]);
      await t.sql`delete from zugriffe`;
      await withoutLog(async () => expect(await organize()).not.toContain("4711 Euro"));
    });

    it("nennt in jeder anderen Antwort nur, was gerade geschrieben wurde", async () => {
      const id = await addMail("vorhanden");
      const field = await create("/api/felder", { name: "Vorhanden", typ: "text" });
      const base = `/api/dokumente/${id}`;
      await t.anfrage(`${base}/ordnung`, json({ felder: [{ feldId: field, wert: "Geheimtext-feld" }] }), owner);
      const first = {
        art: "beleg",
        entstanden: "2026-01-01",
        titel: "Geheimtext-titel",
        korrespondent: "Geheimtext-k",
      };
      await t.anfrage(`${base}/einordnung`, json(first), owner);
      const note = await create(`${base}/notizen`, { text: "Geheimtext-notiz" });
      const tag = await create("/api/tags", { name: "Neu", farbe: "blau" });
      const link = await create(`${base}/links`, { tage: 1 });
      const calls: Record<string, [string, unknown]> = {
        "POST /api/dokumente/sammeln": ["/api/dokumente/sammeln", { ids: [id], tagsHinzu: [tag] }],
        "POST /api/dokumente/:id/einordnung": [`${base}/einordnung`, { art: "beleg", entstanden: "2026-01-02" }],
        "POST /api/dokumente/:id/verlaengerung": [`${base}/verlaengerung`, { art: "unbefristet" }],
        "POST /api/dokumente/:id/notizen": [`${base}/notizen`, { text: "neu" }],
        "POST /api/dokumente/:id/notizen/:notiz/zurueckziehen": [`${base}/notizen/${note}/zurueckziehen`, {}],
        "POST /api/dokumente/:id/links": [`${base}/links`, { tage: 1 }],
        "POST /api/dokumente/:id/links/:link/widerrufen": [`${base}/links/${link}/widerrufen`, {}],
      };
      for (const [route, [path, body]] of Object.entries(calls)) {
        const res = await t.anfrage(path, json(body), owner);
        expect(res.status, route).toBeLessThan(300);
        expect(await res.text(), route).not.toContain("Geheimtext");
      }
    });
  });

  it.each(["Schnittstelle", "MCP"])(
    "sagt, dass die Ordnung gespeichert ist, wenn nur der Eintrag scheitert (%s)",
    async (via) => {
      const id = await addFile(`gespeichert-${via}.pdf`);
      const tag = await create("/api/tags", { name: `Gespeichert ${via}` });
      await withoutLog(async () => {
        if (via === "MCP") {
          const answer = await callTool("dokument_ordnen", { id, tagsHinzu: [tag] });
          expect(answer).toContain("Die Änderung ist gespeichert");
          expect(answer).toContain('"isError":true');
          return;
        }
        const res = await t.anfrage(`/api/dokumente/${id}/ordnung`, json({ tagsHinzu: [tag] }), owner);
        expect([res.status, await res.json()]).toEqual([
          503,
          { fehler: expect.stringContaining("Die Änderung ist gespeichert"), code: "saved_not_logged" },
        ]);
      });
      expect(await t.sql`select tag_id from dokument_tags where dokument_id = ${id}`).toEqual([{ tag_id: tag }]);
    },
  );

  it("antwortet ohne Dokument auf jeder Route mit 404, nie mit 503, und trägt nichts ein", async () => {
    const paths = Object.entries(ROUTE_RULES)
      .filter(([route, rule]) => route.startsWith("GET ") && "documents" in rule && rule.documents === "path")
      .map(([route]) => route.slice(4).replace(":nr", "1"));
    expect(paths).toContain("/api/dokumente/:id/vorschlag");
    for (const an of [true, false]) {
      await t.anfrage("/api/zugriffsprotokoll", json({ an, tage: 30 }, "PUT"), owner);
      for (const id of ["00000000-0000-4000-8000-000000000000", "abc", "%61bc"])
        for (const path of paths) {
          const url = `${path.replace(":id", id)}${path.endsWith("/suche") ? "?q=x" : ""}`;
          expect((await t.anfrage(url, {}, owner)).status, url).toBe(404);
        }
    }
    expect(await accesses()).toEqual([]);
  });

  it("macht aus gleichzeitigem Öffnen einen Eintrag, auch wenn das Eintragen dauert", async () => {
    const id = await addFile("langsam.pdf");
    await t.sql`create function test_langsam() returns trigger language plpgsql as 'begin perform pg_sleep(0.3); return new; end'`;
    await t.sql`create trigger test_langsam before insert on zugriffe for each row execute function test_langsam()`;
    try {
      const all = await Promise.all(
        Array.from({ length: 6 }, (_, i) => t.anfrage(`/api/dokumente/${i % 2 ? id : id.toUpperCase()}`, {}, advisor)),
      );
      expect(new Set(all.map((r) => r.status))).toEqual(new Set([200]));
      expect(await accesses()).toEqual([`geoeffnet:${id}`]);
    } finally {
      await t.sql`drop trigger test_langsam on zugriffe`;
    }
  });
});
