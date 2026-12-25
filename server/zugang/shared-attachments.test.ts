import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { sammeln } from "../ordnung/zuordnung.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { sichtBedingung, sichtbareIds } from "./sicht.ts";

/* Dieselbe Datei hängt an mehreren Mails: was ein Mitarbeiter davon sieht und ordnen darf (docs/zugaenge.md) */
describe.skipIf(!testDatenbankUrl)("Gemeinsame Anhänge gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  type Attached = { name: string; type: string; content: string };

  const post = (path: string, body: unknown, cookie = owner) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const status = async (id: string, cookie: string) => (await t.anfrage(`/api/dokumente/${id}`, {}, cookie)).status;
  const pdf = (name: string): Attached => ({
    name: `${name}.pdf`,
    type: "application/pdf",
    content: `%PDF-1.7\n% ${name}\n`,
  });
  const message = (to: string, subject: string, files: Attached[]) =>
    [
      "From: chef@example.org",
      `To: ${to}@example.org`,
      `Subject: ${subject}`,
      `Content-Type: multipart/mixed; boundary="${subject}"`,
      "",
      `--${subject}`,
      "",
      "Text",
      ...files.flatMap((f) => [
        `--${subject}`,
        `Content-Type: ${f.type}`,
        `Content-Disposition: attachment; filename="${f.name}"`,
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(f.content).toString("base64"),
      ]),
      `--${subject}--`,
      "",
    ].join("\r\n");
  const eml = (name: string, content: string): Attached => ({ name: `${name}.eml`, type: "message/rfc822", content });
  async function mail(raw: string) {
    const form = new FormData();
    form.append("datei", new File([raw], "mail.eml"));
    const { neu } = await (await t.anfrage("/api/mails", { method: "POST", body: form }, owner)).json();
    const view = await (await t.anfrage(`/api/dokumente/${neu[0]}/mail`, {}, owner)).json();
    return { id: neu[0] as string, files: view.anhaenge.map((a: { dokumentId: string }) => a.dokumentId) as string[] };
  }
  const tag = async (name: string) => (await (await post("/api/tags", { name })).json()).id as string;
  const organize = async (id: string, change: unknown, cookie = owner) =>
    (await post(`/api/dokumente/${id}/ordnung`, change, cookie)).status;
  const employee = (name: string, sichtbereich: Partial<Scope>) =>
    zugangAnlegen(t, owner, `${name}@example.org`, { rolle: "mitarbeiter", recht: "bearbeiten", sichtbereich });

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  it("lässt die Sicht auf andere Mails gleich, wenn ein Mitarbeiter einen Anhang mit einem Tag versieht", async () => {
    const project = await tag("Projekt");
    const foreign = await mail(message("tom", "fremd-a", [pdf("a")]));
    const own = await mail(message("mia-a", "eigen-a", [pdf("a")]));
    await organize(foreign.id, { tagsHinzu: [project] });
    const mia = await employee("mia-a", { tags: [project], mailadressen: ["mia-a@example.org"] });
    const file = own.files[0]!;
    expect(await status(foreign.id, mia)).toBe(404);
    expect(await organize(file, { tagsHinzu: [project] }, mia)).toBe(409);
    const bulk = await post("/api/dokumente/sammeln", { ids: [own.id, file], tagsHinzu: [project] }, mia);
    expect(bulk.status).toBe(409);
    expect((await bulk.json()).ergebnisse[1].fehler).toMatch(/Mail/);
    expect(await status(foreign.id, mia)).toBe(404);
    // Die eigene Mail und Änderungen, die nichts öffnen, gehen weiter; der Inhaber darf alles
    expect(await organize(own.id, { tagsHinzu: [project] }, mia)).toBe(200);
    expect(await organize(file, { tagsHinzu: [await tag("Anderes")] }, mia)).toBe(200);
    expect(await organize(file, { tagsHinzu: [project] })).toBe(200);
    expect(await status(foreign.id, mia)).toBe(200);
    expect(await organize(file, { tagsHinzu: [await tag("Weiteres")] }, mia)).toBe(200);
  });

  it("ebenso beim Entfernen eines Tags, bei Dokumenttyp und Einordnung mit Korrespondent", async () => {
    const [project, internal] = [await tag("Projekt B"), await tag("Intern B")];
    const foreign = await mail(message("tom", "fremd-b", [pdf("b")]));
    const own = await mail(message("mia-b", "eigen-b", [pdf("b")]));
    await organize(own.files[0]!, { tagsHinzu: [internal] });
    const mia = await employee("mia-b", { tags: [project], ohneOrdnung: true, mailadressen: ["mia-b@example.org"] });
    expect(await organize(own.files[0]!, { tagsWeg: [internal] }, mia)).toBe(409);
    expect(await status(foreign.id, mia)).toBe(404);

    const { id: type } = await (await post("/api/dokumenttypen", { name: "Vertrag" })).json();
    const { id: partner } = await (await post("/api/korrespondenten", { name: "Muster GmbH" })).json();
    await organize(foreign.id, { dokumenttyp: type, korrespondent: partner });
    const byType = await employee("typ", { dokumenttypen: [type], mailadressen: ["mia-b@example.org"] });
    expect(await organize(own.files[0]!, { dokumenttyp: type }, byType)).toBe(409);
    const byPartner = await employee("partner", { korrespondenten: [partner], mailadressen: ["mia-b@example.org"] });
    const classify = { art: "beleg", entstanden: "2026-01-01", korrespondent: "Muster GmbH" };
    const res = await post(`/api/dokumente/${own.files[0]}/einordnung`, classify, byPartner);
    expect(res.status).toBe(409);
    expect((await res.json()).fehler).toMatch(/Mail/);
    expect([await status(foreign.id, byType), await status(foreign.id, byPartner)]).toEqual([404, 404]);
  });

  it("gilt auch, wenn der Inhaber gleichzeitig einen anderen Anhang ordnet oder die Mail gerade verbirgt", async () => {
    const project = await tag("Projekt C");
    const foreign = await mail(message("tom", "fremd-c", [pdf("c1"), pdf("c2")]));
    const own = await mail(message("mia-c", "eigen-c", [pdf("c1")]));
    await organize(foreign.id, { tagsHinzu: [project] });
    await organize(foreign.files[1]!, { tagsHinzu: [project] });
    const bereich: Scope = {
      tags: [project],
      dokumenttypen: [],
      korrespondenten: [],
      ohneTags: [],
      ohneOrdnung: false,
      mailadressen: ["mia-c@example.org"],
      nurEigeneMails: false,
    };
    const db = drizzle(t.sql) as unknown as Datenbank;
    const change = { tagsHinzu: [project], tagsWeg: [], felder: [] };
    // Der Inhaber nimmt den Tag weg, seine Transaktion läuft noch, während die Änderung des Mitarbeiters beginnt
    await organize(own.files[0]!, { tagsHinzu: [project] });
    expect(await sichtbareIds(db, [foreign.id], { bereich, nutzerId: "x" })).toEqual(new Set([foreign.id]));
    const pending = await mitAkteur(t.db, "inhaber", async (tx) => {
      await tx.execute(sql`delete from dokument_tags where dokument_id = ${own.files[0]!}`);
      const change1 = sammeln(db, [own.files[0]!], change, "mia", { bereich, nutzerId: "x" });
      await new Promise((ok) => setTimeout(ok, 500));
      return { change1 };
    });
    expect((await pending.change1).ok).toBe(false);
    expect(await sichtbareIds(db, [foreign.id], { bereich, nutzerId: "x" })).toEqual(new Set());
  });

  it("verbirgt die eigene Mail auch, wenn der ausgeschlossene Tag an einem gemeinsamen Anhang steht", async () => {
    const secret = await tag("Gehalt");
    await mail(message("tom", "fremd-d", [pdf("d")]));
    const own = await mail(message("mia-d", "eigen-d", [pdf("d")]));
    const mia = await employee("mia-d", {
      mailadressen: ["mia-d@example.org"],
      nurEigeneMails: true,
      ohneTags: [secret],
    });
    expect([await status(own.id, mia), await status(own.files[0]!, mia)]).toEqual([200, 200]);
    await organize(own.files[0]!, { tagsHinzu: [secret] });
    expect([await status(own.id, mia), await status(own.files[0]!, mia)]).toEqual([404, 404]);
  });

  it("verbirgt eine Mail auch, wenn der ausgeschlossene Tag erst in einer angehängten Mail vorkommt", async () => {
    const secret = await tag("Personal");
    const inner = message("lea", "innen", [pdf("e")]);
    const middle = message("lea", "mitte", [eml("innen", inner)]);
    const f = await mail(inner);
    await mail(middle);
    const own = await mail(message("mia-e", "aussen", [eml("mitte", middle)]));
    const byAddress = await employee("mia-e", {
      mailadressen: ["mia-e@example.org"],
      nurEigeneMails: true,
      ohneTags: [secret],
    });
    const byExclusion = await employee("rest", { ohneTags: [secret] });
    expect([await status(own.id, byAddress), await status(own.id, byExclusion)]).toEqual([200, 200]);
    await organize(f.files[0]!, { tagsHinzu: [secret] });
    expect([await status(own.id, byAddress), await status(own.id, byExclusion)]).toEqual([404, 404]);
    expect(await status(own.id, owner)).toBe(200);
  });

  it("kommt für viele und für einzelne Zeilen zum selben Ergebnis", async () => {
    const names = ["r1", "r2", "r3"];
    const tags = await Promise.all(names.map((n) => tag(n)));
    const raw = names.map((n) => message("tom", `rechenweg-${n}`, [pdf(n), pdf("rechenweg")]));
    for (const [i, r] of raw.entries()) {
      const m = await mail(r);
      await organize(m.files[0]!, { tagsHinzu: [tags[i]!] });
      if (i) await organize(m.id, { tagsHinzu: [tags[0]!] });
      await mail(message(i ? "mia-g" : "tom", `huelle-${i}`, [eml("innen", r), pdf(`${i}-extra`)]));
    }
    const db = drizzle(t.sql) as unknown as Datenbank;
    const all = (await t.sql<{ id: string }[]>`select id from dokumente`).map((d) => d.id);
    const pick = (n: number) => tags.filter((_, i) => (n >> i) & 1);
    for (const mailadressen of [[], ["mia-g@example.org"], ["chef@example.org", "x@example.org"]])
      for (let n = 0; n < 64; n += 3) {
        const bereich: Scope = {
          tags: pick(n & 7),
          dokumenttypen: [],
          korrespondenten: [],
          ohneTags: pick(n >> 3),
          ohneOrdnung: n % 2 === 0,
          mailadressen,
          nurEigeneMails: false,
        };
        const sicht = { bereich, nutzerId: "x" };
        const many = await db.execute<{ id: string }>(
          sql`select d.id from dokumente d where ${sichtBedingung("d.id", sicht)}`,
        );
        const few = await sichtbareIds(db, all, sicht);
        expect([...many].map((r) => r.id).sort(), JSON.stringify(bereich)).toEqual([...few].sort());
      }
  });

  it("kommt mit Mails zurecht, die im Kreis aneinander hängen", async () => {
    const secret = await tag("Kreis");
    const a = await mail(message("mia-f", "kreis-a", []));
    const b = await mail(message("tom", "kreis-b", []));
    await t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      for (const [m, d] of [
        [a.id, b.id],
        [b.id, a.id],
      ])
        await tx`insert into mail_verweise (mail_dokument_id, dokument_id, dateiname, eingebettet)
                 values (${m!}, ${d!}, 'x.eml', false)`;
    });
    const mia = await employee("mia-f", { mailadressen: ["mia-f@example.org"], ohneTags: [secret] });
    expect(await status(a.id, mia)).toBe(200);
    expect(await organize(a.id, { tagsHinzu: [await tag("Kreis frei")] }, mia)).toBe(200);
    await organize(b.id, { tagsHinzu: [secret] });
    expect(await status(a.id, mia)).toBe(404);
  });

  /** Eine Mail, an der eine Mail hängt, an der wieder eine mit einer Datei hängt; jede liegt auch einzeln im Archiv */
  async function nested(name: string) {
    const inner = message("lea", `innen-${name}`, [pdf(name)]);
    const middle = message("lea", `mitte-${name}`, [eml("innen", inner)]);
    const i = await mail(inner);
    const m = await mail(middle);
    const o = await mail(message("lea", `aussen-${name}`, [eml("mitte", middle)]));
    expect([m.files, o.files]).toEqual([[i.id], [m.id]]);
    return { mails: [i.id, m.id, o.id], file: i.files[0]! };
  }
  const listed = async (cookie: string) =>
    (await (await t.anfrage("/api/dokumente?proSeite=100", {}, cookie)).json()).map((d: { id: string }) => d.id);

  it("zeigt eine Mail nur, wenn auch alles darin im Sichtbereich liegt, über alle Ebenen", async () => {
    const project = await tag("Ebenen");
    const n = await nested("ebenen");
    for (const id of n.mails) await organize(id, { tagsHinzu: [project] });
    const mia = await employee("mia-ebenen", { tags: [project] });
    for (const id of n.mails) expect(await status(id, mia)).toBe(404);
    expect(await listed(mia)).toEqual([]);
    await organize(n.file, { tagsHinzu: [project] });
    for (const id of n.mails) expect(await status(id, mia)).toBe(200);
    expect((await listed(mia)).sort()).toEqual([...n.mails, n.file].sort());
  });

  it("zeigt dem Prüfer eine Mail nur, wenn auch alles darin im Zeitraum liegt, über alle Ebenen", async () => {
    const n = await nested("zeitraum");
    const classify = (id: string, entstanden: string) =>
      post(`/api/dokumente/${id}/einordnung`, { art: "beleg", entstanden });
    for (const id of n.mails) await classify(id, "2021-05-01");
    await classify(n.file, "2019-05-01");
    const auditor = await zugangAnlegen(t, owner, "pruefer-ebenen@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2021-01-01", bis: "2021-12-31" },
    });
    for (const id of n.mails) expect(await status(id, auditor)).toBe(404);
    expect(await listed(auditor)).toEqual([]);
    await classify(n.file, "2021-05-02");
    for (const id of n.mails) expect(await status(id, auditor)).toBe(200);
  });

  it("entscheidet für Listen und einzelne Dokumente gleich, auch bei Kreisen", async () => {
    const project = await tag("Zufall");
    const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
    const all = Array.from({ length: 60 }, (_, i) => id(i));
    // Fester Zufall, damit ein Fehler wiederkehrt
    const links = all.flatMap((mail, i) =>
      i % 3
        ? [
            [mail, all[(i * 7 + 5) % 60]!],
            [mail, all[(i * 11 + 2) % 60]!],
          ]
        : [],
    );
    const tagged = new Set(all.filter((_, i) => i % 13));
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      for (const [i, d] of all.entries())
        await tx`insert into dokumente (id, sha256, groesse, mime_type, quelle) values (${d}, ${String(i).padStart(64, "0")}, 1, 'message/rfc822', 'mail')`;
      for (const [m, f] of links as [string, string][])
        await tx`insert into mail_verweise (mail_dokument_id, dokument_id, eingebettet) values (${m}, ${f}, false)`;
      for (const d of tagged) await tx`insert into dokument_tags (dokument_id, tag_id) values (${d}, ${project})`;
    });
    const inside = (start: string) => {
      const seen = new Set([start]);
      for (const x of seen) for (const [m, f] of links) if (m === x) seen.add(f!);
      return [...seen];
    };
    const expected = all.filter((d) => inside(d).every((x) => tagged.has(x))).sort();
    expect(expected.length).toBeGreaterThan(5);
    expect(expected.length).toBeLessThan(tagged.size);
    const sicht = {
      nutzerId: "x",
      bereich: { tags: [project], dokumenttypen: [], korrespondenten: [], ohneTags: [], ohneOrdnung: false },
    };
    const db = drizzle(t.sql) as unknown as Datenbank;
    const many = await db.execute<{ id: string }>(
      sql`select d.id from dokumente d where ${sichtBedingung("d.id", sicht)}`,
    );
    expect([...many].map((r) => r.id).sort()).toEqual(expected);
    expect([...(await sichtbareIds(db, all, sicht))].sort()).toEqual(expected);
  });
});
