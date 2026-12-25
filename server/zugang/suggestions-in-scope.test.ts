import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Suggestions } from "../../shared/api/documents.ts";
import type { Scope } from "../../shared/roles.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { NEUER_KORRESPONDENT } from "./sicht.ts";

/* Vorschläge und Korrespondenten für Mitarbeiter: nur, was ihr Sichtbereich zeigt (docs/zugaenge.md) */
describe.skipIf(!testDatenbankUrl)("Vorschläge im Sichtbereich", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let project: string;
  let hidden: string;
  let listed: string;
  /** Eine Mail mit einem Anhang, der im Projekt liegt */
  let mail: string;
  let file: string;

  const post = (path: string, body: unknown, cookie = owner) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const created = async (path: string, body: unknown) => {
    const res = await post(path, body);
    expect(res.status).toBe(201);
    return (await res.json()).id as string;
  };
  const suggestions = async (cookie: string): Promise<Suggestions> =>
    (await t.anfrage(`/api/dokumente/${file}/vorschlag`, {}, cookie)).json();
  const employee = (name: string, sichtbereich: Partial<Scope>) =>
    zugangAnlegen(t, owner, `${name}@example.org`, { rolle: "mitarbeiter", recht: "bearbeiten", sichtbereich });
  const classify = async (korrespondent: string, cookie: string) => {
    const body = { art: "beleg", entstanden: "2024-01-01", korrespondent };
    const res = await post(`/api/dokumente/${file}/einordnung`, body, cookie);
    return { status: res.status, message: (await res.json()).fehler as string | undefined };
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    project = await created("/api/tags", { name: "Projekt" });
    hidden = await created("/api/tags", { name: "Leitung" });
    listed = await created("/api/korrespondenten", { name: "Stadtwerke" });
    await created("/api/korrespondenten", { name: "Druckerei" });
    const form = new FormData();
    const raw = [
      "From: kunde@example.net",
      "To: info@example.org",
      "Subject: Angebot",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "",
      "Text",
      "--b",
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="plan.pdf"',
      "",
      "%PDF-1.7",
      "--b--",
      "",
    ].join("\r\n");
    form.append("datei", new File([raw], "mail.eml"));
    mail = (await (await t.anfrage("/api/mails", { method: "POST", body: form }, owner)).json()).neu[0];
    file = (await (await t.anfrage(`/api/dokumente/${mail}/mail`, {}, owner)).json()).anhaenge[0].dokumentId;
    await post(`/api/dokumente/${file}/ordnung`, { tagsHinzu: [project], korrespondent: listed });
    await created("/api/regeln", {
      name: "Angebote",
      wenn: { absender: "kunde@example.net" },
      dann: "geschaeftsbrief",
      ordnung: { tags: [project] },
    });
    const answer = {
      art: "geschaeftsbrief",
      entstanden: "2024-01-01",
      titel: "Angebot",
      korrespondent: "Druckerei",
      begruendung: "Betreff",
    };
    await t.sql`insert into ki_vorschlaege (dokument_id, vorschlag, modell) values (${file}, ${JSON.stringify(answer)}::jsonb, 'm')`;
    const [run] = await t.sql`insert into importe (art, gestartet_von) values ('export', 'test') returning id`;
    await t.sql`insert into import_eintraege (import_id, paperless_id, ergebnis, dokument_id, titel, korrespondent)
                values (${run!.id}, 1, 'uebernommen', ${file}, 'Plan', 'Druckerei')`;
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  it("nennt dem Inhaber alles", async () => {
    const s = await suggestions(owner);
    expect(s.vorschlag?.regel.name).toBe("Angebote");
    expect(s.ki).toMatchObject({ titel: "Angebot", korrespondent: "Druckerei", begruendung: "Betreff" });
    expect(s.import).toMatchObject({ titel: "Plan", korrespondent: "Druckerei" });
  });

  it("stützt sich bei einem Anhang nur auf seine Mail, wenn der Zugang auch sie sieht", async () => {
    const cookie = await employee("nur-anhang", { tags: [project] });
    const without = await suggestions(cookie);
    expect(without.vorschlag).toBeNull();
    expect(without.ki).toMatchObject({ art: "geschaeftsbrief", titel: null, begruendung: "" });
    expect(without.import).toMatchObject({ titel: "Plan" });

    await post(`/api/dokumente/${mail}/ordnung`, { tagsHinzu: [project] });
    const both = await suggestions(cookie);
    expect(both.vorschlag?.regel.name).toBe("Angebote");
    expect(both.ki).toMatchObject({ titel: "Angebot", begruendung: "Betreff" });
    await post(`/api/dokumente/${mail}/ordnung`, { tagsWeg: [project] });
  });

  it("lässt eine Regel weg, von deren Vorschlag im Sichtbereich nichts bleibt", async () => {
    await created("/api/regeln", {
      name: "Leitung",
      wenn: { absender: "chef@example.net" },
      dann: null,
      ordnung: { tags: [hidden] },
    });
    const form = new FormData();
    const raw = "From: chef@example.net\r\nTo: info@example.org\r\nSubject: Notiz\r\n\r\nText\r\n";
    form.append("datei", new File([raw], "notiz.eml"));
    const id = (await (await t.anfrage("/api/mails", { method: "POST", body: form }, owner)).json()).neu[0];
    await post(`/api/dokumente/${id}/ordnung`, { tagsHinzu: [project] });
    const cookie = await employee("ohne-leitung", { ohneTags: [hidden] });
    const read = async (c: string) =>
      ((await (await t.anfrage(`/api/dokumente/${id}/vorschlag`, {}, c)).json()) as Suggestions).vorschlag;
    expect((await read(owner))?.regel.name).toBe("Leitung");
    expect(await read(cookie)).toBeNull();
  });

  it("nennt Korrespondenten nur aus der Liste des Zugangs", async () => {
    const all = await suggestions(await employee("alle-korrespondenten", { ohneTags: [hidden] }));
    expect([all.ki?.korrespondent, all.import?.korrespondent]).toEqual(["Druckerei", "Druckerei"]);
    const one = await suggestions(await employee("ein-korrespondent", { korrespondenten: [listed] }));
    expect([one.ki?.korrespondent, one.import?.korrespondent]).toEqual([null, null]);
  });

  it("ordnet nur mit Korrespondenten aus der Liste des Zugangs ein, mit derselben Meldung für alle anderen", async () => {
    const rejected = { status: 409, message: NEUER_KORRESPONDENT };
    const one = await employee("einordnen-einer", { korrespondenten: [listed] });
    expect(await classify("Druckerei", one)).toEqual(rejected);
    expect(await classify("Gibt es nicht GmbH", one)).toEqual(rejected);
    expect((await classify("stadtwerke", one)).status).toBe(201);

    // Mit nur eigenen Mails steht in der Liste, was an seinen Dokumenten vorkommt
    const own = await employee("einordnen-eigene", { mailadressen: ["info@example.org"], nurEigeneMails: true });
    expect(await classify("Druckerei", own)).toEqual(rejected);
    expect((await classify("Stadtwerke", own)).status).toBe(201);
  });

  it("lässt den Korrespondenten, den das Dokument schon hat, beim Einordnen stehen", async () => {
    expect((await classify("Druckerei", owner)).status).toBe(201);
    const other = await employee("behaelt", { korrespondenten: [listed], mailadressen: ["info@example.org"] });
    expect((await classify("Druckerei", other)).status).toBe(201);
    expect((await classify("druckerei", other)).status).toBe(201);
    expect((await classify("Gibt es nicht GmbH", other)).status).toBe(409);
    expect((await classify("Stadtwerke", other)).status).toBe(201);
    // Jetzt hat es einen anderen; der frühere steht nicht in der Liste
    expect(await classify("Druckerei", other)).toEqual({ status: 409, message: NEUER_KORRESPONDENT });
  });

  it("lässt den Namen aus der letzten Einordnung stehen, auch wenn das Dokument keinen Korrespondenten mehr hat", async () => {
    const other = await employee("alter-name", { korrespondenten: [listed], mailadressen: ["info@example.org"] });
    expect((await classify("Druckerei", owner)).status).toBe(201);
    expect((await post(`/api/dokumente/${file}/ordnung`, { korrespondent: null })).status).toBe(200);
    expect((await classify("Druckerei", other)).status).toBe(201);
    const read = await (await t.anfrage(`/api/dokumente/${file}`, {}, other)).json();
    expect(read.einordnung.korrespondent).toBe("Druckerei");
    expect(read.korrespondent).toBeNull();
    expect((await classify("Stadtwerke", other)).status).toBe(201);
    expect(await classify("Druckerei", other)).toEqual({ status: 409, message: NEUER_KORRESPONDENT });
  });

  it("wendet beim Ordnen dieselbe Regel an wie beim Einordnen", async () => {
    const other = await employee("ordnen", { korrespondenten: [listed], mailadressen: ["info@example.org"] });
    const all = await (await t.anfrage("/api/korrespondenten", {}, owner)).json();
    const printer = all.find((k: { name: string }) => k.name === "Druckerei").id;
    const assign = (korrespondent: string | null, cookie: string) =>
      post(`/api/dokumente/${file}/ordnung`, { korrespondent }, cookie);
    expect((await assign(listed, owner)).status).toBe(200);
    const refused = await assign(printer, other);
    expect([refused.status, (await refused.json()).fehler]).toEqual([409, NEUER_KORRESPONDENT]);
    expect((await assign(listed, other)).status).toBe(200);
    expect((await assign(printer, owner)).status).toBe(200);
    // Den das Dokument schon hat, darf er noch einmal schicken
    expect((await assign(printer, other)).status).toBe(200);
    expect((await assign(listed, owner)).status).toBe(200);
  });

  it("nennt den Verkäufer einer E-Rechnung nur, wenn er in der Liste des Zugangs steht", async () => {
    const invoice = { profil: "x", nummer: "RE-1", verkaeufer: "Druckerei" };
    await t.sql`insert into inhalte (dokument_id, text, erechnung) values (${file}, '', ${JSON.stringify(invoice)}::jsonb)`;
    expect((await suggestions(owner)).erechnung).toMatchObject({ nummer: "RE-1", verkaeufer: "Druckerei" });
    const one = await suggestions(await employee("verkaeufer", { korrespondenten: [listed], tags: [project] }));
    expect(one.erechnung).toMatchObject({ nummer: "RE-1", verkaeufer: null });
  });
});
