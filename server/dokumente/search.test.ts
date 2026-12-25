import { sql as query } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import type { Datenbank } from "../db/client.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { anzahl, type ListenAbfrage, listen } from "./dokumente.ts";

/*
 * Jeder Weg der Suche für sich, mit festen Erwartungen: Dateiname, heutiger Titel, Volltext, Archivnummer, Notiz, Mail
 * und Anhang, dazu Sicht, Gruppe und Filter; dann die Reihenfolge „Beste Treffer“.
 */
describe.skipIf(!testDatenbankUrl)("Wege der Suche und beste Treffer", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let db: Datenbank;
  let tag: string;
  const ids = new Map<string, string>();
  const TODAY = "2026-12-24";

  /** Was die Liste zur Suche zeigt, ohne Endung, in ihrer Reihenfolge; die Gesamtzahl passt immer dazu */
  const search = async (suche: string, rest: Partial<Parameters<typeof listen>[1]> = {}) => {
    const { limit, versatz, sortierung, ...filter } = rest;
    const abfrage: ListenAbfrage = { suche, heute: TODAY, notizen: true, ...filter };
    const found = await listen(db, { ...abfrage, limit: limit ?? 200, versatz, sortierung });
    if (limit === undefined) expect(await anzahl(db, abfrage)).toBe(found.length);
    return found.map((d) => d.dateiname!.replace(/\.\w+$/, ""));
  };
  const hits = async (suche: string, rest?: Parameters<typeof search>[1]) => (await search(suche, rest)).sort();

  const scope = (part: Partial<Scope>) => ({
    nutzerId: "x",
    bereich: { tags: [], dokumenttypen: [], korrespondenten: [], ohneTags: [], ohneOrdnung: false, ...part } as Scope,
  });

  beforeAll(async () => {
    t = await testApp();
    db = drizzle(t.sql) as unknown as Datenbank;
    await t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const add = async (dateiname: string, { text = "", titles = [] as string[], day = "2026-01-01" } = {}) => {
        const n = ids.size + 1;
        const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
          values (${String(n).padStart(64, "0")}, 1, 'application/pdf', ${dateiname}, 'upload',
                  ${`2026-06-01T10:${String(n).padStart(2, "0")}:00Z`}) returning id`;
        ids.set(dateiname.replace(/\.\w+$/, ""), d!.id);
        if (text) await tx`insert into inhalte (dokument_id, text) values (${d!.id}, ${text})`;
        for (const [i, titel] of titles.entries())
          await tx`insert into einordnungen (dokument_id, art, entstanden, titel, erstellt_am)
            values (${d!.id}, 'frei', ${day}, ${titel}, ${`2026-07-0${i + 1}T10:00:00Z`})`;
        return d!.id as string;
      };
      await add("Hausratversicherung.pdf");
      await add("umbenannt.pdf", { titles: ["Altertum", "Wärmepumpe Keller"] });
      await add("rabatt_100%.pdf");
      await add("rabattX100Y.pdf");
      const noted = await add("mit-notiz.pdf");
      await tx`insert into notizen (dokument_id, text, erstellt_von)
        values (${noted}, 'Rückfrage beim Dachdecker', 'test')`;
      const [withdrawn] = await tx`insert into notizen (dokument_id, text, erstellt_von)
        values (${noted}, 'Irrtum beim Klempner', 'test') returning id`;
      await tx`insert into notiz_widerrufe (notiz_id, widerrufen_von) values (${withdrawn!.id}, 'test')`;
      const tagged = await add("mit-tag.pdf", { text: "Solaranlage, Solaranlage" });
      [{ id: tag }] = (await tx`insert into tags (name) values ('Solaranlage') returning id`) as unknown as [
        { id: string },
      ];
      await tx`insert into dokument_tags (dokument_id, tag_id) values (${tagged}, ${tag})`;
      const mail = await add("Einladung.eml");
      await tx`insert into mails (dokument_id, verweise, von, an, kopie, betreff)
        values (${mail}, '{}', 'chef@geheim.example', '{}', '{}', 'Kündigung Mustermann')`;
      await tx`insert into inhalte (dokument_id, text) values (${mail}, 'Bitte vertraulich behandeln')`;
      const file = await add("anhang.pdf", { text: "Zeugnis und Abrechnung", titles: ["Akte Hausrat"] });
      await tx`insert into mail_anhaenge (mail_dokument_id, anhang_dokument_id, eingebettet) values (${mail}, ${file}, false)`;
      await tx`insert into dokument_tags (dokument_id, tag_id) values (${file}, ${tag})`;
      // Für die Reihenfolge: das unwichtigste zuletzt eingegangen
      await add("scan-1.pdf", { titles: ["Fahrrad Leasing"] });
      await add("scan-2.pdf", { text: "Ein Fahrrad. Das Fahrrad und noch ein Fahrrad, alles Fahrrad." });
      await add("scan-3.pdf", { titles: ["Zwei Fahrräder"] });
      await add("scan-4.pdf", { text: `Ein Fahrrad ${"und vieles andere mehr, was hier steht ".repeat(20)}` });
    });
  }, 180_000);
  afterAll(() => t?.aufraeumen());

  it.each([
    ["Teil des Dateinamens", "ratvers", ["Hausratversicherung"]],
    ["Teil des Titels", "umpe Kel", ["umbenannt"]],
    ["ein alter Titel trifft nicht", "Altertum", []],
    ["% und _ gelten wörtlich", "t_100%", ["rabatt_100%"]],
    ["Notiz, deutsch gebeugt", "Dachdeckern", ["mit-notiz"]],
    ["zurückgezogene Notiz", "Klempner", []],
    ["Name eines Tags", "Solaranlagen", ["anhang", "mit-tag"]],
    ["Absender und Betreff, auch am Anhang", "Kündigung", ["Einladung", "anhang"]],
    ["Text der Mail", "vertraulich", ["Einladung"]],
    ["nur Stoppwörter treffen nichts im Text", "und das", []],
    ["nur Zeichen ohne Wort", "&|!", []],
  ])("%s", async (_name, suche, expected) => {
    expect(await hits(suche)).toEqual(expected);
  });

  it("ohne Text alles, auch bei Leerzeichen; ASN mit und ohne Kürzel; Notizen nur auf Wunsch", async () => {
    expect(await hits("")).toHaveLength(ids.size);
    expect(await hits("   ", { sortierung: "treffer" })).toHaveLength(ids.size);
    const [a] = await t.sql`select nummer from archivnummern where dokument_id = ${ids.get("umbenannt")!}`;
    expect(await hits(`ASN ${a!.nummer}`)).toEqual(["umbenannt"]);
    expect(await hits(String(a!.nummer))).toContain("umbenannt");
    expect(await hits("Dachdecker", { notizen: false })).toEqual([]);
  });

  it("verbindet die Suche mit Gruppe und Filter", async () => {
    expect(await hits("Fahrrad", { gruppe: "frei" })).toEqual(["scan-1", "scan-3"]);
    expect(await hits("Fahrrad", { gruppe: "offen" })).toEqual(["scan-2", "scan-4"]);
    expect(await hits("Kündigung", { ordnung: { tags: [tag] } as ListenAbfrage["ordnung"] })).toEqual(["anhang"]);
    expect(await hits("betreff:kündigung Einladung")).toEqual(["Einladung"]);
  });

  it("findet einen Anhang nicht über seine Mail, wenn die Sicht sie nicht sieht, sonst über seinen eigenen Text", async () => {
    const sicht = scope({ tags: [tag] });
    expect(await hits("", { sicht })).toEqual(["anhang", "mit-tag"]);
    for (const sortierung of ["neu", "treffer"] as const) {
      expect(await hits("Kündigung", { sicht, sortierung })).toEqual([]);
      expect(await hits("geheim.example", { sicht, sortierung })).toEqual([]);
      expect(await hits("Zeugnis", { sicht, sortierung })).toEqual(["anhang"]);
      expect(await hits("Fahrrad", { sicht, sortierung })).toEqual([]);
    }
  });

  it.each([
    ["ein Ausschluss", "-Kündigung", ["anhang", "mit-tag"]],
    ["Wort und Ausschluss", "Zeugnis -Kündigung", ["anhang"]],
    ["ein Wort aus dem eigenen Text ausgeschlossen", "-Zeugnis", ["mit-tag"]],
    ["mit OR", "Fahrrad or -geheim.example", ["anhang", "mit-tag"]],
    ["eine Wortfolge ausgeschlossen", '-"Kündigung Mustermann"', ["anhang", "mit-tag"]],
    ["eine Wortfolge über zwei Angaben", '"Hausrat Zeugnis"', ["anhang"]],
  ])("wertet bei Anhängen fremder Mails nur deren eigenen Text aus: %s", async (_name, suche, expected) => {
    const sicht = scope({ tags: [tag] });
    for (const sortierung of ["neu", "treffer"] as const)
      expect(await hits(suche, { sicht, sortierung })).toEqual(expected);
  });

  it("verrät auch durch die Reihenfolge nichts aus einer Mail, die die Sicht nicht sieht", async () => {
    // Beide treffen über das Tag, mit-tag nennt es öfter; „Kündigung“ steht nur im Betreff der Mail zu anhang
    const suche = "Solaranlage or Kündigung";
    const visible = await search(suche, { sortierung: "treffer" });
    expect(visible.indexOf("anhang")).toBeLessThan(visible.indexOf("mit-tag"));
    expect(await search(suche, { sicht: scope({ tags: [tag] }), sortierung: "treffer" })).toEqual([
      "mit-tag",
      "anhang",
    ]);
  });

  it("Rang nutzt bei Anhängen fremder Mails nur deren eigenen Text, auch wenn nur Name oder Notiz trifft", async () => {
    const own = await t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const [{ id: own }] = (await tx`insert into tags (name) values ('Ablage') returning id`) as unknown as [
        { id: string },
      ];
      const add = async (n: number, name: string) => {
        const [d] = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle, eingegangen_am)
          values (${`f${String(n).padStart(63, "0")}`}, 1, 'application/pdf', ${name}, 'upload', ${`2026-05-0${n}T10:00:00Z`}) returning id`;
        return d!.id as string;
      };
      const mail = await add(1, "Rundschreiben.eml");
      await tx`insert into mails (dokument_id, verweise, von, an, kopie, betreff)
        values (${mail}, '{}', 'a@example.org', '{}', '{}', 'Umzug Büroschlüssel')`;
      const file = await add(2, "Plan-Büroschl-alt.pdf");
      await tx`insert into mail_anhaenge (mail_dokument_id, anhang_dokument_id, eingebettet) values (${mail}, ${file}, false)`;
      for (const d of [file, await add(3, "Plan-Büroschl-neu.pdf")]) {
        await tx`insert into dokument_tags (dokument_id, tag_id) values (${d}, ${own})`;
        await tx`insert into notizen (dokument_id, text, erstellt_von) values (${d}, 'Umzug Büroschlüssel Zettel', 'test')`;
      }
      return own;
    });
    const rest = { sicht: scope({ tags: [own] }), sortierung: "treffer" as const };
    // Beide treffen gleich gut, also das zuletzt Eingegangene zuerst
    for (const suche of ["Umzug Büroschlüssel Zettel", "Zettel Lohn or Zettel Umzug", "Büroschl"])
      expect(await search(suche, rest), suche).toEqual(["Plan-Büroschl-neu", "Plan-Büroschl-alt"]);
  });

  it("beste Treffer: Titel und Dateiname zuerst, dann der Text nach Häufigkeit; sonst zuletzt Eingegangenes", async () => {
    expect(await search("Fahrrad")).toEqual(["scan-4", "scan-3", "scan-2", "scan-1"]);
    expect(await search("Fahrrad", { sortierung: "treffer" })).toEqual(["scan-1", "scan-3", "scan-2", "scan-4"]);
    const pages = await Promise.all(
      [0, 1, 2, 3].map((versatz) => search("Fahrrad", { sortierung: "treffer", limit: 1, versatz })),
    );
    expect(pages.flat()).toEqual(["scan-1", "scan-3", "scan-2", "scan-4"]);
  });

  it("beste Treffer: gleich gute nach Eingang, die gesuchte Archivnummer vor allem anderen", async () => {
    expect(await search("scan", { sortierung: "treffer" })).toEqual(["scan-4", "scan-3", "scan-2", "scan-1"]);
    const [a] = await t.sql`select nummer from archivnummern where dokument_id = ${ids.get("Hausratversicherung")!}`;
    expect((await search(String(a!.nummer), { sortierung: "treffer" }))[0]).toBe("Hausratversicherung");
  });

  it("sucht den Volltext über seinen Index", async () => {
    const plan: string[] = [];
    // In einem so kleinen Archiv läse Postgres sonst immer die ganze Tabelle; mit OR über alle Wege ginge es gar nicht
    await db.transaction(async (tx) => {
      await tx.execute(query`set local enable_seqscan = off`);
      const explain = {
        execute: async (q: ReturnType<typeof query>) => {
          if (!new PgDialect().sqlToQuery(q).sql.startsWith("set "))
            for (const r of await tx.execute(query`explain ${q}`)) plan.push(String(r["QUERY PLAN"]));
          return [];
        },
        transaction: (run: (tx: unknown) => unknown) => run(explain),
      } as unknown as Datenbank;
      await anzahl(explain, { suche: "Fahrrad", heute: TODAY, notizen: true });
    });
    expect(plan.join("\n")).toContain("suchtexte_vektor");
    expect(plan.join("\n")).not.toContain("Seq Scan on suchtexte");
  });
});
