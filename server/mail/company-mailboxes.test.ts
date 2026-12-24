import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanyMailboxes } from "../../shared/api/operations.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import { meldungenSammeln } from "../benachrichtigungen/anlaesse.ts";
import { Anlaesse } from "../benachrichtigungen/einstellungen.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { alleAbrufen } from "./abruf.ts";
import { syncCompanyMailboxes } from "./company-mailboxes.ts";
import { TEST_APP, testMicrosoft, testUser } from "./test-microsoft.ts";

/* Alle Postfächer einer Firma aus Microsoft 365 (docs/eingang.md), gegen Postgres und ein nachgebautes Microsoft */
describe.skipIf(!testDatenbankUrl)("Firmenpostfächer aus Microsoft 365", () => {
  let ms: ReturnType<typeof testMicrosoft>;
  let t: Awaited<ReturnType<typeof testApp>>;
  let inhaber: string;
  const offen: (typeof t)[] = [];

  const senden = (methode: string, pfad: string, body?: unknown, cookie = inhaber) =>
    t.anfrage(
      pfad,
      body === undefined
        ? { method: methode }
        : { method: methode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const einrichten = (mehr: object = {}) =>
    senden("PUT", "/api/firmenzugang", { ...TEST_APP, postfach: "anna@firma.example", ...mehr });
  const laden = async () => (await (await senden("GET", "/api/firmenzugang")).json()) as Serialized<CompanyMailboxes>;
  const postfach = async (adresse: string) => (await laden()).postfaecher.find((p) => p.adresse === adresse)!;
  const verbinden = async (adresse: string, ordner = ["posteingang", "gesendet"]) =>
    senden("POST", `/api/firmenpostfaecher/${(await postfach(adresse)).id}/verbinden`, { ordner });
  const abgleichen = () => senden("POST", "/api/firmenzugang/abgleichen");
  const abrufen = () => alleAbrufen(t, t.schluessel, ms.oeffnen, { abfragen: ms.abfragen });
  const anzahl = async (tabelle: "quellen" | "dokumente" | "mails" | "firmenzugaenge") =>
    (await t.sql`select count(*)::int as n from ${t.sql(tabelle)}`)[0]!.n;

  beforeEach(async () => {
    ms = testMicrosoft([testUser("anna", "Anna Ahorn"), testUser("bernd", "Bernd Birke"), testUser("info", "Info")]);
    for (const a of ["anna", "bernd", "info"]) ms.postfach(`${a}@firma.example`);
    t = await testApp({ oeffnen: ms.oeffnen, abfragen: ms.abfragen, pruefZeitMs: 2_000 });
    offen.push(t);
    inhaber = (await t.registrieren("chefin@example.org")).cookie;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    for (const a of offen) await a.aufraeumen();
  });

  it("listet nach dem Einrichten alle Postfächer über mehrere Seiten, archiviert aber noch keines", async () => {
    expect(await laden()).toEqual({ zugang: null, postfaecher: [] });
    expect((await einrichten()).status).toBe(200);
    const stand = await laden();
    expect(stand.zugang).toMatchObject({ anbieter: "microsoft", mandant: "firma.example", letzterFehler: null });
    expect(stand.postfaecher.map((p) => [p.name, p.adresse, p.ordner, p.gesehen])).toEqual([
      ["Anna Ahorn", "anna@firma.example", [], true],
      ["Bernd Birke", "bernd@firma.example", [], true],
      ["Info", "info@firma.example", [], true],
    ]);
    expect(await anzahl("quellen")).toBe(0);
  });

  it("lässt Gäste und Konten ohne Adresse aus der Liste", async () => {
    ms.stand.users.push(testUser("dienst", "Dienst", null), {
      ...testUser("gast", "Gast", "gast@andere.example"),
      userPrincipalName: "gast_andere.example#EXT#@firma.onmicrosoft.com",
    });
    await einrichten();
    expect((await laden()).postfaecher).toHaveLength(3);
  });

  it("speichert nichts, wenn App, Liste oder Prüfpostfach scheitern, und nennt den Grund", async () => {
    const falsch = await einrichten({ geheimnis: "falsch-geheim" });
    expect(falsch.status).toBe(422);
    const antwort = await falsch.text();
    expect(JSON.parse(antwort)).toMatchObject({ grund: "app", details: "OAuth: invalid_client" });
    expect(antwort).not.toMatch(/falsch-geheim|AADSTS/);

    ms.stand.listeGesperrt = true;
    const liste = await einrichten();
    expect([liste.status, await liste.json()]).toMatchObject([422, { grund: "verzeichnis" }]);
    ms.stand.listeGesperrt = false;

    ms.stand.freigegeben.delete("anna@firma.example");
    const ohne = await einrichten();
    const text = await ohne.text();
    expect([ohne.status, JSON.parse(text)]).toMatchObject([422, { grund: "postfach" }]);
    expect(text).not.toContain("token-imap");
    expect(await anzahl("firmenzugaenge")).toBe(0);
  });

  it("nimmt nur einen einzelnen Mandanten an", async () => {
    for (const mandant of ["common", "organizations", "consumers", "../firma", "firma"])
      expect((await einrichten({ mandant })).status).toBe(400);
    expect(ms.stand.anfragen).toEqual([]);
  });

  it("archiviert Posteingang und Gesendet unverändert, eine interne Mail mit gleichen Rohdaten einmal", async () => {
    await einrichten();
    const intern = ms.mailRoh(1, "intern");
    ms.einliefern("anna@firma.example", intern, "Gesendete Elemente");
    ms.einliefern("bernd@firma.example", intern);
    ms.einliefern("bernd@firma.example", ms.mailRoh(2, "extern"));
    ms.einliefern("info@firma.example", ms.mailRoh(3, "nicht-gewaehlt"));
    for (const a of ["anna@firma.example", "bernd@firma.example"]) {
      const res = await verbinden(a);
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ ordner: ["INBOX", "Gesendete Elemente"] });
    }
    await abrufen();
    expect(await anzahl("mails")).toBe(2);
    const roh = await t.sql`select sha256 from dokumente`;
    const dateien = await Promise.all(roh.map((d) => t.speicher.laden(d.sha256)));
    expect(dateien.some((d) => Buffer.from(d).equals(Buffer.from(intern)))).toBe(true);
    // Ein zweiter Abruf holt nichts noch einmal
    const zweiter = await abrufen();
    expect(Object.values(zweiter).map((r) => [r.neu, r.doppelt, r.fehler])).toEqual(Array(4).fill([0, 0, null]));
  });

  it("verbindet nur, was gewählt ist, und zweimal dasselbe nur einmal", async () => {
    await einrichten();
    expect((await verbinden("anna@firma.example", ["posteingang"])).status).toBe(201);
    await Promise.all([verbinden("anna@firma.example"), verbinden("anna@firma.example")]);
    expect((await postfach("anna@firma.example")).ordner).toEqual(["INBOX", "Gesendete Elemente"]);
    expect(await anzahl("quellen")).toBe(2);
    expect((await verbinden("anna@firma.example", [])).status).toBe(400);
    expect((await senden("POST", "/api/firmenpostfaecher/x/verbinden", { ordner: ["posteingang"] })).status).toBe(404);
  });

  it("legt nichts an, wenn der Ordner für Gesendetes fehlt", async () => {
    ms.postfach("ohne@firma.example", { gesendet: "" });
    ms.stand.users.push(testUser("ohne"));
    await einrichten();
    const res = await verbinden("ohne@firma.example");
    expect([res.status, await res.json()]).toMatchObject([422, { grund: "ordner" }]);
    expect(await anzahl("quellen")).toBe(0);
  });

  it("zeigt den Fehler am gesperrten Postfach und ruft die übrigen weiter ab", async () => {
    await einrichten();
    await verbinden("anna@firma.example");
    await verbinden("bernd@firma.example");
    ms.stand.freigegeben.delete("anna@firma.example");
    ms.einliefern("bernd@firma.example", ms.mailRoh(1));
    await abrufen();
    const fehler = await t.sql`select benutzer, letzter_fehler from quellen order by benutzer, ordner`;
    expect(fehler.map((q) => [q.benutzer, q.letzter_fehler])).toEqual([
      ["anna@firma.example", "Die Anmeldung beim Postfach ist fehlgeschlagen"],
      ["anna@firma.example", "Die Anmeldung beim Postfach ist fehlgeschlagen"],
      ["bernd@firma.example", null],
      ["bernd@firma.example", null],
    ]);
    expect(await anzahl("mails")).toBe(1);
  });

  it("ruft die übrigen auch ab, wenn ein Postfach unerwartet abbricht", async () => {
    await einrichten();
    await verbinden("anna@firma.example", ["posteingang"]);
    await verbinden("bernd@firma.example", ["posteingang"]);
    await verbinden("info@firma.example", ["posteingang"]);
    ms.einliefern("info@firma.example", ms.mailRoh(1));
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Eine Quelle wird entfernt, nachdem der Lauf die Liste gelesen hat; ihr Abruf wirft
    await alleAbrufen(
      t,
      t.schluessel,
      async (z) => {
        if (z.benutzer.startsWith("anna")) await t.sql`delete from quellen where benutzer = 'bernd@firma.example'`;
        return ms.oeffnen(z);
      },
      { abfragen: ms.abfragen },
    );
    expect(await anzahl("mails")).toBe(1);
  });

  it("meldet ein neues Postfach am nächsten Tag und archiviert es nicht ohne Klick", async () => {
    await einrichten();
    ms.stand.users.push(testUser("clara", "Clara Conrad"));
    ms.postfach("clara@firma.example");
    ms.einliefern("clara@firma.example", ms.mailRoh(1));
    const abgleich = (jetzt: Date) =>
      syncCompanyMailboxes(t.db, t.schluessel, "system:abgleich", { abfragen: ms.abfragen, nurFaellig: true, jetzt });
    expect(await abgleich(new Date(Date.now() + 60_000))).toBeNull();
    expect((await laden()).postfaecher).toHaveLength(3);
    await abgleich(new Date(Date.now() + 24 * 3_600_000));
    const neu = await postfach("clara@firma.example");
    expect(neu).toMatchObject({ gesehen: false, ordner: [], verschwundenAm: null });
    await abrufen();
    expect([await anzahl("quellen"), await anzahl("mails")]).toEqual([0, 0]);

    expect((await senden("POST", "/api/firmenpostfaecher/gesehen", { ids: [neu.id] })).status).toBe(204);
    expect((await postfach("clara@firma.example")).gesehen).toBe(true);
    await abgleichen();
    expect((await postfach("clara@firma.example")).gesehen).toBe(true);
  });

  it("meldet ein verschwundenes Postfach; Archiviertes bleibt, abgerufen wird es nicht mehr", async () => {
    await einrichten();
    ms.einliefern("bernd@firma.example", ms.mailRoh(1));
    await verbinden("bernd@firma.example");
    await abrufen();
    const [bernd, info] = [ms.stand.users[1]!, ms.stand.users[2]!];
    ms.stand.users = [ms.stand.users[0]!];
    expect((await abgleichen()).status).toBe(200);
    const weg = await postfach("bernd@firma.example");
    expect(weg.gesehen).toBe(false);
    expect(weg.verschwundenAm).not.toBeNull();
    expect(await anzahl("mails")).toBe(1);

    // Die Adresse bekommt jemand anderes: kein Abruf, bevor der Inhaber dieses Postfach wählt
    ms.stand.users.push({ ...bernd, id: "id-nachfolge", displayName: "Nachfolge" });
    await abgleichen();
    ms.einliefern("bernd@firma.example", ms.mailRoh(2));
    await abrufen();
    expect(await anzahl("mails")).toBe(1);
    const [q] = await t.sql`select letzter_fehler from quellen where ordner = 'INBOX'`;
    expect(q!.letzter_fehler).toBe("Das Postfach gibt es bei Microsoft 365 nicht mehr");

    // Ohne Quellen fällt ein verschwundenes Postfach nach dem Hinweis aus der Liste
    const infoWeg = await postfach(info.mail!);
    await senden("POST", "/api/firmenpostfaecher/gesehen", { ids: [infoWeg.id, weg.id] });
    expect((await laden()).postfaecher.map((p) => p.name)).toEqual(["Anna Ahorn", "Bernd Birke", "Nachfolge"]);
  });

  it("folgt einer neuen Adresse, ohne von vorn abzurufen", async () => {
    await einrichten();
    ms.einliefern("anna@firma.example", ms.mailRoh(1));
    await verbinden("anna@firma.example", ["posteingang"]);
    await abrufen();
    ms.stand.users[0] = { ...ms.stand.users[0]!, mail: "anna.neu@firma.example" };
    await abgleichen();
    const [q] = await t.sql`select benutzer, letzte_uid::int from quellen`;
    expect(q).toEqual({ benutzer: "anna.neu@firma.example", letzte_uid: 1 });
  });

  it("lässt die Liste bei einem Fehler des Anbieters, wie sie ist, und zeigt ihn", async () => {
    await einrichten();
    ms.stand.listeGesperrt = true;
    const res = await abgleichen();
    expect(res.status).toBe(502);
    ms.stand.listeGesperrt = false;
    ms.stand.users = [];
    await abgleichen();
    const stand = await laden();
    expect(stand.postfaecher.every((p) => p.verschwundenAm === null)).toBe(true);
    expect(stand.zugang!.letzterFehler).toMatch(/keine Postfächer/);
  });

  it("nennt Geheimnis und Tokens nirgends und Personen ohne Anbindung nicht im Protokoll", async () => {
    const antworten = [await (await einrichten()).text()];
    antworten.push(await (await verbinden("anna@firma.example")).text());
    antworten.push(await (await senden("GET", "/api/quellen")).text(), JSON.stringify(await laden()));
    await abrufen();
    const audit = JSON.stringify(await t.sql`select * from audit_log`);
    const [z] = await t.sql`select ciphertext from firmenzugaenge`;
    for (const text of [...antworten, audit, (z!.ciphertext as Buffer).toString("latin1")])
      expect(text).not.toMatch(/app-geheimnis|token-(graph|imap)|"ciphertext"/);
    expect(audit).toContain("firmenzugaenge");
    expect(audit).not.toMatch(/Bernd|bernd@|id-bernd/);
  });

  it("erneuert das Geheimnis, wechselt den Mandanten aber nicht unter angebundenen Postfächern", async () => {
    await einrichten();
    await verbinden("anna@firma.example", ["posteingang"]);
    ms.stand.geheimnis = "neues-geheimnis~2";
    await abrufen();
    expect((await t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toBe("OAuth: invalid_client");
    expect((await einrichten({ geheimnis: "neues-geheimnis~2" })).status).toBe(200);
    await abrufen();
    expect((await t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toBeNull();
    const wechsel = await einrichten({ geheimnis: "neues-geheimnis~2", mandant: "andere.example" });
    expect(wechsel.status).toBe(409);
    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(409);
    const [q] = await t.sql`select id from quellen`;
    expect((await senden("DELETE", `/api/quellen/${q!.id}`)).status).toBe(204);
    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(204);
    expect(await laden()).toEqual({ zugang: null, postfaecher: [] });
    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(404);
  });

  it("nennt in der Verfahrensdokumentation die angebundenen Postfächer, von den übrigen nur die Zahl", async () => {
    await einrichten();
    await verbinden("anna@firma.example");
    const doku = await (await senden("GET", "/api/verfahrensdoku")).text();
    expect(doku).toContain("Postfach „anna@firma.example (Posteingang)“: anna@firma.example auf outlook.office365.com");
    expect(doku).toContain("3 Postfächer; angebunden: 1 (Liste unten), nicht angebunden und nicht archiviert: 2");
    expect(doku).not.toMatch(/bernd@|Bernd/);
  });

  it("meldet Änderungen per Benachrichtigung nur mit Zahlen, bis der Inhaber sie bestätigt", async () => {
    await einrichten();
    const lage = (tage = 0) => ({ jetzt: new Date(Date.now() + tage * 86_400_000), heute: "2026-01-01" });
    const melden = async (tage = 0) =>
      (await meldungenSammeln(t.db, Anlaesse.parse({}), lage(tage))).filter((x) => x.anlass === "postfach");
    expect(await melden()).toEqual([]);
    ms.stand.users = [ms.stand.users[0]!, testUser("clara", "Clara"), testUser("dora", "Dora")];
    await abgleichen();
    const [meldung] = await melden();
    expect(meldung!.zeilen.join(" ")).toMatch(/Neu in Microsoft 365: 2 Postfächer.*Nicht mehr.*: 2 Postfächer/);
    expect(JSON.stringify(meldung)).not.toMatch(/Clara|clara|Bernd|bernd/);
    const ids = (await laden()).postfaecher.filter((p) => !p.gesehen).map((p) => p.id);
    await senden("POST", "/api/firmenpostfaecher/gesehen", { ids });
    expect(await melden()).toEqual([]);
    expect((await melden(5)).map((x) => x.betreff)).toEqual([
      "Belegt: Liste der Postfächer aus Microsoft 365 nicht abgeglichen",
    ]);
  });

  it("lässt nur den Inhaber mit Sitzung einrichten, wählen und die Liste sehen", async () => {
    await einrichten();
    const { id } = await postfach("anna@firma.example");
    const andere = [
      await zugangAnlegen(t, inhaber, "steuer@example.org", { rolle: "steuerberatung" }),
      await zugangAnlegen(t, inhaber, "pruefer@example.org", {
        rolle: "pruefer",
        zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
      }),
      await zugangAnlegen(t, inhaber, "mit@example.org", {
        rolle: "mitarbeiter",
        recht: "bearbeiten",
        sichtbereich: {},
      }),
    ];
    const token = { authorization: `Bearer ${await tokenAnlegen(t, inhaber, "schreiben")}` };
    const wege = [
      ["GET", "/api/firmenzugang"],
      ["PUT", "/api/firmenzugang"],
      ["DELETE", "/api/firmenzugang"],
      ["POST", "/api/firmenzugang/abgleichen"],
      ["POST", "/api/firmenpostfaecher/gesehen"],
      ["POST", `/api/firmenpostfaecher/${id}/verbinden`],
    ] as const;
    for (const [methode, pfad] of wege) {
      for (const cookie of andere) expect((await senden(methode, pfad, undefined, cookie)).status).toBe(403);
      expect((await t.anfrage(pfad, { method: methode, headers: token })).status).toBe(403);
      expect((await t.anfrage(pfad, { method: methode })).status).toBe(401);
    }
    expect(await anzahl("quellen")).toBe(0);
  });
});
