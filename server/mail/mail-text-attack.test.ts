import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pruefen } from "../dokumente/dokumente.ts";
import { kettePruefen } from "../pruefung/kette.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { asLegacyMail, bypassTriggers } from "./test-mail-text.ts";

/*
 * Angriffe auf den Text einer Mail, der nicht versiegelt ist: Die Trigger lehnen sie ab, auch für den Eigentümer der
 * Tabellen, und was an ihnen vorbei geschieht, ist ein Befund. Als App-Rolle: server/db/rollen.test.ts.
 */
describe.skipIf(!testDatenbankUrl)("Angriffe auf den Text einer Mail", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let count = 0;

  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());

  const document = async () => {
    const [d] = await t.sql`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
      values (${String(++count).padStart(64, "0")}, 1, 'message/rfc822', 'm.eml', 'mail') returning id`;
    return d!.id as string;
  };
  const addMail = async (text: string) => {
    const id = await document();
    await t.sql`insert into mails (dokument_id, verweise, an, betreff, text) values (${id}, '{}', '{}', 'S', ${text})`;
    return id;
  };
  const remove = async (id: string) => {
    await t.sql`insert into einordnungen (dokument_id, art, entstanden) values (${id}, 'frei', '2026-01-01')`;
    await t.sql`insert into loeschungen (dokument_id, beantragt_von, bestaetigt_von, bestaetigt_am)
      values (${id}, 'a', 'a', now())`;
  };
  const saved = async (id: string) =>
    (
      await t.sql<
        { text: string; salt: Buffer<ArrayBuffer> }[]
      >`select text, salt from mail_texts where dokument_id = ${id}`
    )[0]!;

  it("lehnt Ändern, Löschen und Leeren ab, solange die Löschung nicht bestätigt ist", async () => {
    const id = await addMail("Original");
    await expect(t.sql`update mail_texts set text = 'anders' where dokument_id = ${id}`).rejects.toThrow(/nur ergänzt/);
    await expect(t.sql`update mail_texts set salt = decode(repeat('00', 32), 'hex')`).rejects.toThrow(/nur ergänzt/);
    await expect(t.sql`delete from mail_texts where dokument_id = ${id}`).rejects.toThrow(/bestätigten Löschung/);
    await expect(t.sql`truncate mail_texts`).rejects.toThrow(/nicht geleert/);
    // Ein Antrag ohne Bestätigung reicht nicht
    await t.sql`insert into einordnungen (dokument_id, art, entstanden, frist_bis) values (${id}, 'beleg', '2001-01-01', '2009-12-31')`;
    await t.sql`insert into loeschungen (dokument_id, beantragt_von) values (${id}, 'a')`;
    await expect(t.sql`delete from mail_texts where dokument_id = ${id}`).rejects.toThrow(/bestätigten Löschung/);
    expect((await saved(id)).text).toBe("Original");
    expect(await pruefen(t.db)).toEqual([]);
  });

  it("nimmt keine Mail ohne Text und keine mitgebrachte Prüfsumme an", async () => {
    const id = await document();
    const insert = (values: Record<string, unknown>) =>
      t.sql`insert into mails ${t.sql({ dokument_id: id, verweise: [], an: [], betreff: "S", ...values })}`;
    await expect(insert({})).rejects.toThrow(/braucht ihren Text/);
    await expect(insert({ text_sha256: "0".repeat(64) })).rejects.toThrow(/braucht ihren Text/);
    await expect(insert({ text: "Text", text_sha256: "0".repeat(64) })).rejects.toThrow(/rechnet die Datenbank/);
  });

  it("nimmt einen Text nur zu seiner Mail an, mit passender Prüfsumme und nicht nach der Löschung", async () => {
    const salt = Buffer.alloc(32, 1);
    const insert = (id: string, text: string, value = salt) =>
      t.sql`insert into mail_texts (dokument_id, text, salt) values (${id}, ${text}, ${value})`;
    await expect(insert(await document(), "Ohne Mail")).rejects.toThrow(/passt zu keiner/);
    const legacy = await asLegacyMail(t.sql, () => addMail("Alt"));
    await expect(insert(legacy, "Alt")).rejects.toThrow(/passt zu keiner/);
    const id = await addMail("Weg");
    const before = await saved(id);
    await remove(id);
    // Selbst der richtige Text mit dem richtigen Zufallswert kommt nicht zurück
    await expect(insert(id, before.text, before.salt)).rejects.toThrow(/passt zu keiner/);
    expect(await pruefen(t.db)).toEqual([]);
  });

  it.each([
    ["den Text ändert", "update mail_texts set text = 'gefälscht' where dokument_id = $1", /passt nicht/],
    ["den Zufallswert ändert", "update mail_texts set salt = sha256('x') where dokument_id = $1", /passt nicht/],
    ["den Text entfernt", "delete from mail_texts where dokument_id = $1", /fehlt/],
  ])("meldet, wenn jemand an den Triggern vorbei %s", async (_what, attack, finding) => {
    const id = await addMail("Original");
    const before = await saved(id);
    const [row] = await t.sql`select id from mails where dokument_id = ${id}`;
    expect(await pruefen(t.db)).toEqual([]);
    await bypassTriggers(t.sql, (tx) => tx.unsafe(attack, [id]));
    const expected = [
      { art: "siegel", tabelle: "mails", zeile: row!.id, seq: null, befund: expect.stringMatching(finding) },
    ];
    expect(await pruefen(t.db)).toEqual(expected);
    // Die tägliche Prüfung speichert denselben Befund
    expect(await kettePruefen(t.db, "test")).toMatchObject({ ok: false, befunde: 1, befundListe: expected });
    await bypassTriggers(t.sql, async (tx) => {
      await tx`delete from mail_texts where dokument_id = ${id}`;
      await tx`insert into mail_texts (dokument_id, text, salt) values (${id}, ${before.text}, ${before.salt})`;
    });
    expect(await pruefen(t.db)).toEqual([]);
  });

  it("meldet einen gefälschten Text samt neuer Prüfsumme als Abweichung vom Siegel", async () => {
    const id = await addMail("Original");
    const [before] = await t.sql`select text_sha256 from mails where dokument_id = ${id}`;
    const { text, salt } = await saved(id);
    const write = (value: string, sum: string) =>
      bypassTriggers(t.sql, async (tx) => {
        await tx`update mail_texts set text = ${value} where dokument_id = ${id}`;
        await tx`update mails set text_sha256 = ${sum} where dokument_id = ${id}`;
      });
    const [forged] = await t.sql`select belegt_mail_text_checksum(${salt}, 'gefälscht') as sum`;
    await write("gefälscht", forged!.sum);
    expect(await pruefen(t.db)).toMatchObject([{ art: "abgleich", tabelle: "mails" }]);
    await write(text, before!.text_sha256);
    expect(await pruefen(t.db)).toEqual([]);
  });

  describe("Eingriffe als Eigentümer oder Superuser, danach zurückgerollt", () => {
    const BYPASS = "set local session_replication_role = replica";
    /** Befunde der Prüfung nach dem Eingriff; ein Fehler der Prüfung lässt den Test scheitern */
    const findings = async (...steps: string[]) => {
      const single = postgres(testDatenbankUrl!, { max: 1, onnotice: () => {} });
      try {
        await single.unsafe("begin");
        for (const step of steps) await single.unsafe(step);
        return (await pruefen(drizzle(single))).map((f) => `${f.tabelle}: ${f.befund}`);
      } finally {
        await single.end();
      }
    };

    it.each([
      [
        "der Text NULL ist",
        ["alter table mail_texts alter text drop not null", BYPASS, "update mail_texts set text = null"],
        /passt nicht/,
      ],
      [
        "der Text gefälscht und der Zufallswert NULL ist",
        ["alter table mail_texts alter salt drop not null", BYPASS, "update mail_texts set text = 'x', salt = null"],
        /passt nicht/,
      ],
      [
        "der Text gefälscht und die Spalte der Prüfsumme umbenannt ist",
        ["alter table mails rename text_sha256 to weg", BYPASS, "update mail_texts set text = 'x'"],
        /des Textes der Mail scheitert/,
      ],
      [
        "die Spalte der Prüfsumme entfernt ist",
        ["alter table mails drop text_sha256 cascade"],
        /belegt_doc_mails_3 fehlt[\s\S]*des Textes der Mail scheitert/,
      ],
      ["die Tabelle der Texte entfernt ist", ["drop table mail_texts cascade"], /des Textes der Mail scheitert/],
      [
        "die Tabelle der Texte umbenannt ist",
        ["alter table mail_texts rename to weg"],
        /des Textes der Mail scheitert/,
      ],
    ])("meldet, wenn %s", async (_what, steps, finding) => {
      await addMail("Original");
      expect((await findings(...steps)).join("\n")).toMatch(finding);
    });

    it("meldet einen veränderten Text auch neben vielen anderen Befunden", async () => {
      const added = [];
      for (let n = 0; n < 101; n++) added.push(await addMail("Original"));
      const found = await findings(
        BYPASS,
        "update mails set betreff = 'anders'",
        `update mail_texts set text = 'x' where dokument_id = '${added.at(-1)}'`,
      );
      expect(found.filter((f) => /weichen vom Dokument ab/.test(f)).length).toBeGreaterThanOrEqual(100);
      expect(found).toContainEqual(expect.stringMatching(/passt nicht/));
    });

    it("scheitert, wenn die Funktion der Prüfung fehlt", async () => {
      await expect(findings("drop function belegt_mail_text_problems(integer)")).rejects.toThrow();
    });

    it("meldet eine unlesbare Zeile, ohne andere Befunde zu verdecken", async () => {
      const broken = await addMail("Unlesbar");
      const forged = await addMail("Original");
      const found = await findings(
        "create cast (bytea as text) without function",
        BYPASS,
        `update mail_texts set text = '\\xff'::bytea::text where dokument_id = '${broken}'`,
        `update mail_texts set text = 'x' where dokument_id = '${forged}'`,
        `update dokumente set dateiname = 'anders' where id = '${forged}'`,
      );
      expect(found).toHaveLength(3);
      expect(found).toContainEqual(expect.stringMatching(/^dokumente: /));
      expect(found).toContainEqual(expect.stringMatching(/^mails: Prüfung .*scheitert: /));
      expect(found).toContainEqual(expect.stringMatching(/^mails: .*passt nicht/));
    });
  });

  it("meldet einen Text, der die bestätigte Löschung überlebt hat", async () => {
    const id = await addMail("Übrig");
    const { text, salt } = await saved(id);
    await remove(id);
    await bypassTriggers(
      t.sql,
      (tx) => tx`insert into mail_texts (dokument_id, text, salt) values (${id}, ${text}, ${salt})`,
    );
    expect(await pruefen(t.db)).toMatchObject([
      { art: "siegel", tabelle: "mails", befund: expect.stringMatching(/trotz/) },
    ]);
    // Aufräumen geht auf dem erlaubten Weg: Die Löschung ist bestätigt
    await t.sql`delete from mail_texts where dokument_id = ${id}`;
    expect(await pruefen(t.db)).toEqual([]);
  });
});
