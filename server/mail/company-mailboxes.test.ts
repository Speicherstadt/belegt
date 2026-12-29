import { describe, expect, it, vi } from "vitest";
import { collectNotifications } from "../notifications/occasions.ts";
import { NotificationOccasionsSchema } from "../notifications/settings.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { syncCompanyMailboxes } from "./company-mailboxes.ts";
import { pollAllMailboxes } from "./polling.ts";
import { companyTest } from "./test-company.ts";
import { testUser } from "./test-microsoft.ts";

/* Alle Postfächer einer Firma aus Microsoft 365 (docs/firmenpostfaecher.md), gegen Postgres und ein nachgebautes Microsoft */
describe.skipIf(!testDatenbankUrl)("Firmenpostfächer aus Microsoft 365", () => {
  const c = companyTest();
  const { senden, einrichten, laden, postfach, verbinden, abgleichen, abrufen, anzahl } = c;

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
    c.ms.stand.users.push(testUser("dienst", "Dienst", null), {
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

    c.ms.stand.listeGesperrt = true;
    const liste = await einrichten();
    expect([liste.status, await liste.json()]).toMatchObject([422, { grund: "verzeichnis" }]);
    c.ms.stand.listeGesperrt = false;

    c.ms.stand.freigegeben.delete("anna@firma.example");
    const ohne = await einrichten();
    const text = await ohne.text();
    expect([ohne.status, JSON.parse(text)]).toMatchObject([422, { grund: "postfach" }]);
    expect(text).not.toContain("token-imap");
    expect(await anzahl("firmenzugaenge")).toBe(0);
  });

  it("nimmt nur einen einzelnen Mandanten an", async () => {
    for (const mandant of ["common", "organizations", "consumers", "../firma", "firma"])
      expect((await einrichten({ mandant })).status).toBe(400);
    expect(c.ms.stand.anfragen).toEqual([]);
  });

  it("archiviert Posteingang und Gesendet unverändert, eine interne Mail mit gleichen Rohdaten einmal", async () => {
    await einrichten();
    const intern = c.ms.rawEmail(1, "intern");
    c.ms.einliefern("anna@firma.example", intern, "Gesendete Elemente");
    c.ms.einliefern("bernd@firma.example", intern);
    c.ms.einliefern("bernd@firma.example", c.ms.rawEmail(2, "extern"));
    c.ms.einliefern("info@firma.example", c.ms.rawEmail(3, "nicht-gewaehlt"));
    for (const a of ["anna@firma.example", "bernd@firma.example"]) {
      const res = await verbinden(a);
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ ordner: ["INBOX", "Gesendete Elemente"] });
    }
    await abrufen();
    expect(await anzahl("mails")).toBe(2);
    const roh = await c.t.sql`select sha256 from dokumente`;
    const dateien = await Promise.all(roh.map((d) => c.t.speicher.laden(d.sha256)));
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
    c.ms.postfach("ohne@firma.example", { gesendet: "" });
    c.ms.stand.users.push(testUser("ohne"));
    await einrichten();
    const res = await verbinden("ohne@firma.example");
    expect([res.status, await res.json()]).toMatchObject([422, { grund: "ordner" }]);
    expect(await anzahl("quellen")).toBe(0);
  });

  it("zeigt den Fehler am gesperrten Postfach und ruft die übrigen weiter ab", async () => {
    await einrichten();
    await verbinden("anna@firma.example");
    await verbinden("bernd@firma.example");
    c.ms.stand.freigegeben.delete("anna@firma.example");
    c.ms.einliefern("bernd@firma.example", c.ms.rawEmail(1));
    await abrufen();
    const fehler = await c.t.sql`select benutzer, letzter_fehler from quellen order by benutzer, ordner`;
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
    c.ms.einliefern("info@firma.example", c.ms.rawEmail(1));
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Eine Quelle wird entfernt, nachdem der Lauf die Liste gelesen hat; ihr Abruf wirft
    await pollAllMailboxes(
      c.t,
      c.t.schluessel,
      async (z) => {
        if (z.username.startsWith("anna")) await c.t.sql`delete from quellen where benutzer = 'bernd@firma.example'`;
        return c.ms.oeffnen(z);
      },
      { fetchRequest: c.ms.abfragen },
    );
    expect(await anzahl("mails")).toBe(1);
  });

  it("meldet ein neues Postfach am nächsten Tag und archiviert es nicht ohne Klick", async () => {
    await einrichten();
    c.ms.stand.users.push(testUser("clara", "Clara Conrad"));
    c.ms.postfach("clara@firma.example");
    c.ms.einliefern("clara@firma.example", c.ms.rawEmail(1));
    const abgleich = (jetzt: Date) =>
      syncCompanyMailboxes(c.t.db, c.t.schluessel, "microsoft", "system:abgleich", {
        abfragen: c.ms.abfragen,
        nurFaellig: true,
        jetzt,
      });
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
    c.ms.einliefern("bernd@firma.example", c.ms.rawEmail(1));
    await verbinden("bernd@firma.example");
    await abrufen();
    const [bernd, info] = [c.ms.stand.users[1]!, c.ms.stand.users[2]!];
    c.ms.stand.users = [c.ms.stand.users[0]!];
    expect((await abgleichen()).status).toBe(200);
    const weg = await postfach("bernd@firma.example");
    expect(weg.gesehen).toBe(false);
    expect(weg.verschwundenAm).not.toBeNull();
    expect(await anzahl("mails")).toBe(1);

    // Die Adresse bekommt jemand anderes: kein Abruf, bevor der Inhaber dieses Postfach wählt
    c.ms.stand.users.push({ ...bernd, id: "id-nachfolge", displayName: "Nachfolge" });
    await abgleichen();
    c.ms.einliefern("bernd@firma.example", c.ms.rawEmail(2));
    await abrufen();
    expect(await anzahl("mails")).toBe(1);
    const [q] = await c.t.sql`select letzter_fehler from quellen where ordner = 'INBOX'`;
    expect(q!.letzter_fehler).toBe("Das Postfach gibt es bei Microsoft 365 nicht mehr");

    // Ohne Quellen fällt ein verschwundenes Postfach nach dem Hinweis aus der Liste
    const infoWeg = await postfach(info.mail!);
    await senden("POST", "/api/firmenpostfaecher/gesehen", { ids: [infoWeg.id, weg.id] });
    expect((await laden()).postfaecher.map((p) => p.name)).toEqual(["Anna Ahorn", "Bernd Birke", "Nachfolge"]);
  });

  it("folgt einer neuen Adresse, ohne von vorn abzurufen", async () => {
    await einrichten();
    c.ms.einliefern("anna@firma.example", c.ms.rawEmail(1));
    await verbinden("anna@firma.example", ["posteingang"]);
    await abrufen();
    c.ms.stand.users[0] = { ...c.ms.stand.users[0]!, mail: "anna.neu@firma.example" };
    await abgleichen();
    const [q] = await c.t.sql`select name, benutzer, letzte_uid::int from quellen`;
    expect(q).toEqual({
      name: "anna.neu@firma.example (Posteingang)",
      benutzer: "anna.neu@firma.example",
      letzte_uid: 1,
    });
  });

  it("lässt die Liste bei einem Fehler des Anbieters, wie sie ist, und zeigt ihn", async () => {
    await einrichten();
    c.ms.stand.listeGesperrt = true;
    const res = await abgleichen();
    expect(res.status).toBe(502);
    c.ms.stand.listeGesperrt = false;
    c.ms.stand.users = [];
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
    const audit = JSON.stringify(await c.t.sql`select * from audit_log`);
    const [z] = await c.t.sql`select ciphertext from firmenzugaenge`;
    for (const text of [...antworten, audit, (z!.ciphertext as Buffer).toString("latin1")])
      expect(text).not.toMatch(/app-geheimnis|token-(graph|imap)|"ciphertext"/);
    expect(audit).toContain("firmenzugaenge");
    expect(audit).not.toMatch(/Bernd|bernd@|id-bernd/);
  });

  it("erneuert das Geheimnis, wechselt den Mandanten aber nicht unter angebundenen Postfächern", async () => {
    await einrichten();
    await verbinden("anna@firma.example", ["posteingang"]);
    c.ms.stand.geheimnis = "neues-geheimnis~2";
    await abrufen();
    expect((await c.t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toBe("OAuth: invalid_client");
    expect((await einrichten({ geheimnis: "neues-geheimnis~2" })).status).toBe(200);
    await abrufen();
    expect((await c.t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toBeNull();
    const wechsel = await einrichten({ geheimnis: "neues-geheimnis~2", mandant: "andere.example" });
    expect(wechsel.status).toBe(409);
    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(409);
    const [q] = await c.t.sql`select id from quellen`;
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
    expect(doku).toContain("nicht seine Unterordner");
    expect(doku).not.toMatch(/bernd@|Bernd/);
  });

  it("meldet Änderungen per Benachrichtigung nur mit Zahlen, bis der Inhaber sie bestätigt", async () => {
    await einrichten();
    const time = (days = 0) => ({ now: new Date(Date.now() + days * 86_400_000), today: "2026-01-01" });
    const report = async (days = 0) =>
      (await collectNotifications(c.t.db, NotificationOccasionsSchema.parse({}), time(days))).filter(
        (x) => x.occasion === "postfach",
      );
    expect(await report()).toEqual([]);
    c.ms.stand.users = [c.ms.stand.users[0]!, testUser("clara", "Clara"), testUser("dora", "Dora")];
    await abgleichen();
    const [notification] = await report();
    expect(notification!.lines.join(" ")).toMatch(/Neu in Microsoft 365: 2 Postfächer.*Nicht mehr.*: 2 Postfächer/);
    expect(JSON.stringify(notification)).not.toMatch(/Clara|clara|Bernd|bernd/);
    const ids = (await laden()).postfaecher.filter((p) => !p.gesehen).map((p) => p.id);
    await senden("POST", "/api/firmenpostfaecher/gesehen", { ids });
    expect(await report()).toEqual([]);
    expect((await report(5)).map((x) => x.subject)).toEqual([
      "Belegt: Liste der Postfächer aus Microsoft 365 nicht abgeglichen",
    ]);
  });

  it("lässt nur den Inhaber mit Sitzung einrichten, wählen und die Liste sehen", async () => {
    await einrichten();
    const { id } = await postfach("anna@firma.example");
    const andere = [
      await zugangAnlegen(c.t, c.inhaber, "steuer@example.org", { rolle: "steuerberatung" }),
      await zugangAnlegen(c.t, c.inhaber, "pruefer@example.org", {
        rolle: "pruefer",
        zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
      }),
      await zugangAnlegen(c.t, c.inhaber, "mit@example.org", {
        rolle: "mitarbeiter",
        recht: "bearbeiten",
        sichtbereich: {},
      }),
    ];
    const token = { authorization: `Bearer ${await tokenAnlegen(c.t, c.inhaber, "schreiben")}` };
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
      expect((await c.t.anfrage(pfad, { method: methode, headers: token })).status).toBe(403);
      expect((await c.t.anfrage(pfad, { method: methode })).status).toBe(401);
    }
    expect(await anzahl("quellen")).toBe(0);
  });
});
