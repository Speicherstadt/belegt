import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

  it("enthält den Text der gelöschten Mail in keiner Datei", async () => {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    const owner = (await t.registrieren("anna@example.org")).cookie;
    const advisor = await zugangAnlegen(t, owner, "k@example.org", { rolle: "steuerberatung" });
    const auditor = await zugangAnlegen(t, owner, "p@example.org", {
      rolle: "pruefer",
      zeitraum: { von: today, bis: today },
    });
    const form = new FormData();
    form.append("datei", new File(["From: a@x.org\r\nTo: b@x.org\r\nSubject: S\r\n\r\nExportgeheim\r\n"], "m.eml"));
    const imported = await t.anfrage("/api/mails", { method: "POST", body: form }, owner);
    const id = ((await imported.json()) as { neu: string[] }).neu[0]!;
    const body = JSON.stringify({ art: "frei", entstanden: today });
    const init = { method: "POST", headers: { "content-type": "application/json" }, body };
    await t.anfrage(`/api/dokumente/${id}/einordnung`, init, owner);
    expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, owner)).status).toBe(201);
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
    // Der Eintrag selbst bleibt als Nachweis im Protokoll, mit Kopf und Hinweis
    expect(protocol).toContain("[mit der Löschung entfernt]");
    expect(protocol).toContain("a@x.org");
  });
});
