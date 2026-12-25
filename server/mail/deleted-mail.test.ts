import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONEN } from "../db/migrieren.ts";
import { textFor } from "../matching/attributes.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { addLegacyMail } from "../test-legacy-mail.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";

const EML = "From: absender@x.org\r\nTo: b@x.org\r\nSubject: Betreffzeile\r\n\r\nGeheimer Text, absender@x.org\r\n";

/* „Bestand“: Der Text steht noch in der versiegelten Zeile (vor drizzle/0075_mailtext_getrennt.sql) */
describe.skipIf(!testDatenbankUrl).each(["neu", "Bestand"])("Mail nach der bestätigten Löschung: %s", (kind) => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let id: string;
  const access: Record<string, [RequestInit, string?]> = {};

  beforeAll(async () => {
    t = await testApp();
    const owner = (await t.registrieren("anna@example.org")).cookie;
    const importMail = async () => {
      const form = new FormData();
      form.append("datei", new File([EML], "m.eml"));
      const imported = await t.anfrage("/api/mails", { method: "POST", body: form }, owner);
      return ((await imported.json()) as { neu: string[] }).neu[0]!;
    };
    const legacy = { betreff: "Betreffzeile", text: "Geheimer Text, absender@x.org", von: "absender@x.org" };
    id = kind === "neu" ? await importMail() : await addLegacyMail(t, legacy);
    const employee = await zugangAnlegen(t, owner, "ma@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: { ohneOrdnung: true },
    });
    const token = await tokenAnlegen(t, owner, "lesen");
    access.inhaber = [{}, owner];
    access.mitarbeiter = [{}, employee];
    access.token = [{ headers: { authorization: `Bearer ${token}` } }];
    const classification = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ art: "frei", entstanden: "2026-01-01" }),
    };
    await t.anfrage(`/api/dokumente/${id}/einordnung`, classification, owner);
    expect(await search("inhaber", "Geheimer")).toContain(id);
    expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, owner)).status).toBe(201);
  });
  afterAll(async () => {
    await t?.aufraeumen();
  });

  const get = async (who: string, path: string) => (await t.anfrage(path, ...access[who]!)).text();
  const search = (who: string, words: string) => get(who, `/api/dokumente?suche=${words}`);

  it.each(["inhaber", "mitarbeiter", "token"])("%s bekommt den Text nicht mehr, den Kopf schon", async (who) => {
    const mail = JSON.parse(await get(who, `/api/dokumente/${id}/mail`));
    expect(mail).toMatchObject({ von: "absender@x.org", betreff: "Betreffzeile", text: "" });
  });

  it.each(["inhaber", "mitarbeiter", "token"])(
    "%s findet sie nicht mehr über den Text, über den Kopf schon",
    async (who) => {
      for (const group of ["", "&gruppe=geloescht"]) expect(await search(who, `Geheimer${group}`)).not.toContain(id);
      const found = await search(who, "absender@x.org&gruppe=geloescht");
      expect(found).toContain(id);
      // Auch kein Ausschnitt aus dem Text, wenn der Kopf trifft
      expect(found).not.toContain("Geheimer");
    },
  );

  it("gibt den Vorschlägen keinen Text mehr", async () => {
    expect(await textFor(t.db, id)).toBeNull();
  });

  it("nimmt mit der Migration auch schon gelöschte Mails aus der Suche", async () => {
    await t.db.execute(sql`update suchtexte set text = text || ' Geheimer' where dokument_id = ${id}`);
    expect(await search("inhaber", "Geheimer&gruppe=geloescht")).toContain(id);
    const migration = await readFile(join(MIGRATIONEN, "0062_geloeschte_mail_text.sql"), "utf8");
    await t.db.execute(sql.raw(migration.split("--> statement-breakpoint").at(-1)!));
    expect(await search("inhaber", "Geheimer&gruppe=geloescht")).not.toContain(id);
  });
});
