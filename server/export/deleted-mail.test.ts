import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { addLegacyMail } from "../test-legacy-mail.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

describe.skipIf(!testDatenbankUrl)("Z3-Export nach der Löschung einer Mail", () => {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const HINT = "[mit der Löschung entfernt]";
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookies: Record<string, string>;
  beforeAll(async () => {
    t = await testApp();
    const owner = (await t.registrieren("anna@example.org")).cookie;
    const advisor = await zugangAnlegen(t, owner, "k@example.org", { rolle: "steuerberatung" });
    const auditor = await zugangAnlegen(t, owner, "p@example.org", {
      rolle: "pruefer",
      zeitraum: { von: today, bis: today },
    });
    cookies = { owner, advisor, auditor };
  });
  afterAll(async () => {
    await t?.aufraeumen();
  });

  const importMail = async (): Promise<string> => {
    const form = new FormData();
    form.append("datei", new File(["From: a@x.org\r\nTo: b@x.org\r\nSubject: Neu\r\n\r\nExportgeheim\r\n"], "m.eml"));
    const imported = await t.anfrage("/api/mails", { method: "POST", body: form }, cookies.owner);
    return ((await imported.json()) as { neu: string[] }).neu[0]!;
  };

  // Bei einer älteren Mail steht der Text im Audit-Log; der Hinweis ersetzt ihn, die Zeile einer neuen bleibt, wie sie ist
  it.each([
    ["Neu", importMail, `""text"":null`],
    ["Bestand", () => addLegacyMail(t, { betreff: "Bestand", text: "Exportgeheim" }), `""text"":""${HINT}""`],
  ])("enthält den Text der gelöschten Mail in keiner Datei: %s", async (subject, add, logged) => {
    const id = await add();
    const body = JSON.stringify({ art: "frei", entstanden: today });
    const init = { method: "POST", headers: { "content-type": "application/json" }, body };
    await t.anfrage(`/api/dokumente/${id}/einordnung`, init, cookies.owner);
    expect((await t.anfrage(`/api/dokumente/${id}/loeschung`, { method: "POST" }, cookies.owner)).status).toBe(201);
    const found: string[] = [];
    let protocol = "";
    for (const [who, cookie] of Object.entries(cookies)) {
      const res = await t.anfrage(`/api/export?von=${today}&bis=${today}`, {}, cookie);
      expect(res.status).toBe(200);
      for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer())))) {
        const content = new TextDecoder().decode(bytes);
        if (content.includes("Exportgeheim")) found.push(`${who}: ${name}`);
        if (name === "protokoll.csv") protocol = content;
      }
    }
    expect(found).toEqual([]);
    // Der Eintrag selbst bleibt als Nachweis im Protokoll, mit dem Kopf
    const entry = protocol.split("\n").find((l) => l.includes(";mails;") && l.includes(`""betreff"":""${subject}""`));
    expect(entry).toContain("a@x.org");
    expect(entry).toContain(logged);
  });
});
