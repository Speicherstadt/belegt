import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { trainClassifier } from "./learning.ts";

/*
 * Der gelernte Vorschlag für eingeschränkte Sichten (docs/zugaenge.md): Er nennt keine Zahl aus Dokumenten außerhalb
 * und keine Wörter aus einer Mail, die die Sicht nicht sieht.
 */
describe.skipIf(!testDatenbankUrl)("Gelernter Vorschlag und Sichtbereich", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const asUser =
    (cookie: string) =>
    (path: string, init: RequestInit = {}) =>
      t.anfrage(path, init, cookie);
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const upload = async (name: string) => {
    const f = new FormData();
    f.append("datei", new File([`%PDF-1.7\n% ${name}\n`], name));
    return ((await (await asUser(owner)("/api/dokumente", { method: "POST", body: f })).json()) as { id: string }).id;
  };
  const create = async (path: string, name: string) =>
    ((await (await asUser(owner)(path, json({ name }))).json()) as { id: string }).id;
  const organize = (id: string, change: object) => asUser(owner)(`/api/dokumente/${id}/ordnung`, json(change));
  type Learned = { korrespondent: { name: string; anzahl: number; woerter: string[] } | null } | null;
  const learned = async (cookie: string, id: string) =>
    ((await (await asUser(cookie)(`/api/dokumente/${id}/vorschlag`)).json()) as { gelernt: Learned }).gelernt;

  let personnel: string;
  let project: string;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    personnel = await create("/api/tags", "Personal");
    project = await create("/api/tags", "Projekt");
    // Zwölf Dokumente der Stadtwerke, neun davon Personal (für den Mitarbeiter unsichtbar), drei Projekt
    for (let i = 0; i < 12; i++) {
      const id = await upload(`stadtwerke-strom-abschlag-geheimwort-${i}.pdf`);
      await asUser(owner)(
        `/api/dokumente/${id}/einordnung`,
        json({ art: "beleg", entstanden: "2026-01-02", korrespondent: "Stadtwerke" }),
      );
      await organize(id, { tagsHinzu: [i < 9 ? personnel : project] });
    }
    await trainClassifier(t.db, { force: true });
  });
  afterAll(() => t?.aufraeumen());

  it("zählt für einen Mitarbeiter nur die Dokumente seines Sichtbereichs", async () => {
    const neu = await upload("stadtwerke-strom-abschlag-neu.pdf");
    await organize(neu, { tagsHinzu: [project] });
    const m = await zugangAnlegen(t, owner, "zaehlen@example.org", {
      rolle: "mitarbeiter",
      recht: "bearbeiten",
      sichtbereich: { tags: [project] },
    });
    expect((await learned(owner, neu))?.korrespondent).toMatchObject({ name: "Stadtwerke", anzahl: 12 });
    expect((await learned(m, neu))?.korrespondent).toMatchObject({ name: "Stadtwerke", anzahl: 3 });
  });

  it("nennt bei einem Anhang keine Wörter aus seiner unsichtbaren Mail", async () => {
    const eml = [
      "From: Personal <hr@example.org>",
      "To: anna@example.org",
      "Subject: Geheimwort",
      "Message-ID: <geheimwort@example.org>",
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Text.",
      "--g",
      'Content-Type: application/pdf; name="stadtwerke-strom-abschlag.pdf"',
      'Content-Disposition: attachment; filename="stadtwerke-strom-abschlag.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("%PDF-1.7\n% Anhang\n").toString("base64"),
      "--g--",
      "",
    ].join("\r\n");
    const form = new FormData();
    form.append("datei", new File([eml], "geheim.eml"));
    const { neu } = await (await asUser(owner)("/api/mails", { method: "POST", body: form })).json();
    const mail = await (await asUser(owner)(`/api/dokumente/${neu[0]}/mail`)).json();
    const attachment = mail.anhaenge[0].dokumentId as string;
    await organize(neu[0], { tagsHinzu: [personnel] });
    await organize(attachment, { tagsHinzu: [project] });
    const m = await zugangAnlegen(t, owner, "woerter@example.org", {
      rolle: "mitarbeiter",
      recht: "bearbeiten",
      sichtbereich: { tags: [project], ohneTags: [personnel] },
    });
    // Der Inhaber sieht das Wort aus dem Betreff der Mail als Grund, der Mitarbeiter nicht
    expect((await learned(owner, attachment))?.korrespondent?.woerter).toContain("geheimwort");
    expect((await learned(m, attachment))?.korrespondent?.woerter).not.toContain("geheimwort");
  });
});
