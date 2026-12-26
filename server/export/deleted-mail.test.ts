import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asLegacyMail } from "../mail/test-mail-text.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

describe.skipIf(!testDatenbankUrl)("Z3-Export nach der Löschung einer Mail", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(async () => {
    await t?.aufraeumen();
  });

  it("enthält den Text gelöschter Mails in keiner Datei, neuer wie älterer", async () => {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    const owner = (await t.registrieren("anna@example.org")).cookie;
    const advisor = await zugangAnlegen(t, owner, "k@example.org", { rolle: "steuerberatung" });
    const auditor = await zugangAnlegen(t, owner, "p@example.org", {
      rolle: "pruefer",
      zeitraum: { von: today, bis: today },
    });
    /** Nimmt eine Mail auf, ordnet sie frei ein und löscht sie */
    const addAndDelete = async (from: string) => {
      const form = new FormData();
      const raw = `From: ${from}\r\nTo: b@x.org\r\nSubject: S\r\n\r\nExportgeheim\r\n`;
      form.append("datei", new File([raw], "m.eml"));
      const imported = await t.anfrage("/api/mails", { method: "POST", body: form }, owner);
      const id = ((await imported.json()) as { neu: string[] }).neu[0]!;
      const body = JSON.stringify({ art: "frei", entstanden: today });
      const init = { method: "POST", headers: { "content-type": "application/json" }, body };
      await t.anfrage(`/api/dokumente/${id}/einordnung`, init, owner);
      expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, owner)).status).toBe(201);
    };
    await addAndDelete("neu@x.org");
    await asLegacyMail(t.sql, () => addAndDelete("alt@x.org"));
    const found: string[] = [];
    let protocol = "";
    for (const [who, cookie] of Object.entries({ owner, advisor, auditor })) {
      const res = await t.anfrage(`/api/export?von=${today}&bis=${today}`, {}, cookie);
      expect(res.status).toBe(200);
      for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer())))) {
        const content = new TextDecoder().decode(bytes);
        if (content.includes("Exportgeheim")) found.push(`${who}: ${name}`);
        if (name === "protokoll.csv") protocol = content;
      }
    }
    expect(found).toEqual([]);
    // Die Einträge bleiben als Nachweis im Protokoll: mit Kopf und Prüfsumme, bei älteren mit einem Hinweis statt des Textes
    const entry = (from: string) => protocol.split("\r\n").find((l) => l.includes(";mails;") && l.includes(from));
    expect(entry("alt@x.org")).toContain("[mit der Löschung entfernt]");
    expect(entry("neu@x.org")).not.toContain("[mit der Löschung entfernt]");
    expect(entry("neu@x.org")).toMatch(/text_sha256[":\s]+[0-9a-f]{64}/);
  });
});
