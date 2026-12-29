import { describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { googleCompanyTest } from "./test-company.ts";
import { KEY_SNIPPET, testGoogleUser, testKeyFile } from "./test-google.ts";

/* Alle Postfächer einer Firma aus Google Workspace (docs/firmenpostfaecher.md), gegen Postgres und ein nachgebautes Google */
describe.skipIf(!testDatenbankUrl)("Firmenpostfächer aus Google Workspace", () => {
  const c = googleCompanyTest();
  const { senden, einrichten, laden, postfach, verbinden, abgleichen, abrufen, anzahl } = c;
  const anna = "anna@firma.example";
  const zugang = "/api/firmenzugang?anbieter=google";
  const fehler = async () =>
    (await c.t.sql`select letzter_fehler from quellen order by name`).map((q) => q.letzter_fehler);

  it("listet nach dem Einrichten alle Konten über mehrere Seiten, archiviert aber noch keines", async () => {
    expect(await laden()).toEqual({ zugang: null, postfaecher: [] });
    expect((await einrichten()).status).toBe(200);
    const stand = await laden();
    expect(stand.zugang).toMatchObject({
      anbieter: "google",
      mandant: "firma.example",
      clientId: "101234567890123456789",
      letzterFehler: null,
    });
    expect(stand.postfaecher.map((p) => [p.name, p.adresse, p.ordner, p.gesehen])).toEqual([
      ["Anna Ahorn", anna, [], true],
      ["Bernd Birke", "bernd@firma.example", [], true],
      ["Info", "info@firma.example", [], true],
    ]);
    expect(await anzahl("quellen")).toBe(0);
    // Der Zugang zu Microsoft 365 bleibt davon unberührt
    expect(await (await senden("GET", "/api/firmenzugang")).json()).toEqual({ zugang: null, postfaecher: [] });
  });

  it("fragt nur die festen Adressen von Google, nie die token_uri aus der Datei, und nur mit Leserechten", async () => {
    await einrichten();
    await verbinden(anna, "alle");
    c.google.einliefern(anna, c.google.rawEmail(1));
    await abrufen();
    expect(new Set(c.google.stand.anfragen.map((a) => new URL(a).origin))).toEqual(
      new Set(["https://oauth2.googleapis.com", "https://admin.googleapis.com", "https://gmail.googleapis.com"]),
    );
    expect([...c.google.tokens.values()].every((t) => t.scope.endsWith(".readonly"))).toBe(true);
  });

  it("speichert nichts, wenn Anmeldung, Liste oder Prüfpostfach scheitern, und nennt Grund und Abhilfe", async () => {
    const scheitert = async (grund: string, details: RegExp, mehr: object = {}) => {
      const res = await einrichten(mehr);
      const text = await res.text();
      expect([res.status, JSON.parse(text)]).toMatchObject([422, { grund, details: expect.stringMatching(details) }]);
      expect(text).not.toMatch(/Klartext von Google|Invalid|token-google/);
      expect(text).not.toContain(KEY_SNIPPET);
    };
    const { stand } = c.google;
    stand.schluesselWeg = true;
    await scheitert("app", /Schlüssel/);
    stand.schluesselWeg = false;
    const alle = [...stand.bereiche];
    stand.bereiche.clear();
    await scheitert("app", /Delegierung/);
    stand.bereiche.add(alle[0]!);
    await scheitert("postfach", /Delegierung.*gmail\.readonly/);
    stand.bereiche.add(alle[1]!);
    stand.admins.clear();
    await scheitert("verzeichnis", /Nutzer/);
    stand.admins.add("admin@firma.example");
    await scheitert("postfach", /Konto/, { postfach: "fremd@andere.example" });
    expect(await anzahl("firmenzugaenge")).toBe(0);
  });

  it("nimmt nur die Schlüsseldatei eines Dienstkontos an, ohne nach außen zu fragen", async () => {
    const falsche = [
      "kein json",
      testKeyFile({ type: "authorized_user" }),
      testKeyFile({ private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n" }),
      testKeyFile({ client_email: undefined }),
    ];
    for (const schluessel of falsche) {
      const res = await einrichten({ schluessel });
      const text = await res.text();
      expect(res.status).toBe(400);
      expect(JSON.parse(text).details[0].path).toEqual(["schluessel"]);
      expect(text).not.toContain(KEY_SNIPPET);
    }
    expect((await einrichten({ admin: "kein-konto" })).status).toBe(400);
    expect(c.google.stand.anfragen).toEqual([]);
    expect((await senden("GET", "/api/firmenzugang?anbieter=andere")).status).toBe(400);
  });

  it("holt jede Mail genau einmal und unverändert, gleich mit wie vielen Labels; ohne Spam, Papierkorb und Entwürfe", async () => {
    await einrichten();
    const roh = c.google.rawEmail(1, "mehrfach ÄÖ");
    c.google.einliefern(anna, roh, ["INBOX", "Label_1", "Label_2", "IMPORTANT"]);
    c.google.einliefern(anna, c.google.rawEmail(2), ["SENT"]);
    c.google.einliefern(anna, c.google.rawEmail(3), []);
    for (const [i, l] of ["SPAM", "TRASH", "DRAFT", "CHAT"].entries())
      c.google.einliefern(anna, c.google.rawEmail(10 + i), [l]);
    expect(await (await verbinden(anna, "alle")).json()).toEqual({ ordner: "alle" });
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 3, doppelt: 0, fehler: null }]);
    const dateien = await Promise.all(
      (await c.t.sql`select sha256 from dokumente`).map((d) => c.t.speicher.laden(d.sha256)),
    );
    expect(dateien.some((d) => Buffer.from(d).equals(Buffer.from(roh)))).toBe(true);
    expect(await c.t.sql`select name, art, host, oauth, ciphertext from quellen`).toMatchObject([
      { name: `${anna} (alle Ordner)`, art: "gmail", host: "gmail.googleapis.com", oauth: "google", ciphertext: null },
    ]);
    // Danach nur, was neu ist
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 0, doppelt: 0, fehler: null }]);
    c.google.einliefern(anna, c.google.rawEmail(4));
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, doppelt: 0, fehler: null }]);
  });

  it("holt eine Mail nach, die jemand aus dem Spam holt, und lädt für ein neues Label nichts noch einmal", async () => {
    await einrichten();
    const spam = c.google.einliefern(anna, c.google.rawEmail(1), ["SPAM"]);
    const da = c.google.einliefern(anna, c.google.rawEmail(2));
    await verbinden(anna, "alle");
    await abrufen();
    expect(await anzahl("mails")).toBe(1);
    c.google.umlabeln(anna, spam, { dazu: ["INBOX"], weg: ["SPAM"] });
    c.google.umlabeln(anna, da, { dazu: ["Label_7"], weg: ["UNREAD"] });
    c.google.stand.anfragen.length = 0;
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, doppelt: 0 }]);
    expect(c.google.stand.anfragen.filter((a) => a.includes("format=raw"))).toHaveLength(1);
  });

  it("bindet Posteingang und Gesendet einzeln an, je eine Quelle", async () => {
    await einrichten();
    c.google.einliefern(anna, c.google.rawEmail(1), ["INBOX"]);
    c.google.einliefern(anna, c.google.rawEmail(2), ["SENT"]);
    c.google.einliefern(anna, c.google.rawEmail(3), ["Label_1"]);
    expect(await (await verbinden(anna)).json()).toEqual({ ordner: ["INBOX", "SENT"] });
    await abrufen();
    expect(await anzahl("mails")).toBe(2);
    expect((await postfach(anna)).ordner).toEqual(["INBOX", "SENT"]);
    c.google.einliefern(anna, c.google.rawEmail(4), ["SENT"]);
    c.google.einliefern(anna, c.google.rawEmail(5), ["Label_1"]);
    await abrufen();
    expect(await anzahl("mails")).toBe(3);
    // Später alle Ordner dazu: Was schon da ist, kommt nicht doppelt
    await verbinden(anna, "alle");
    await abrufen();
    expect(await anzahl("mails")).toBe(5);
  });

  it("sperrt Aktionen im Postfach mit Begründung und das Ändern von Server und Ordner", async () => {
    await einrichten();
    await verbinden(anna, ["posteingang"]);
    const id = (await c.t.sql`select id from quellen`)[0]!.id as string;
    for (const aktion of [{ aktion: "gelesen" }, { aktion: "loeschen", loeschenBestaetigt: true }]) {
      const res = await senden("POST", `/api/quellen/${id}/aktion`, aktion);
      expect([res.status, (await res.json()).fehler]).toEqual([409, expect.stringContaining("nur lesen")]);
    }
    const ziel = await senden("POST", `/api/quellen/${id}/aktion`, { aktion: "verschieben", ziel: "Archiv" });
    expect(ziel.status).toBe(409);
    expect((await senden("POST", `/api/quellen/${id}/aktion`, { aktion: "keine" })).status).toBe(200);
    expect((await senden("GET", `/api/quellen/${id}/ordner`)).status).toBe(409);
    for (const e of [{ ordner: "SPAM" }, { host: "angreifer.example", passwort: "x" }])
      expect((await senden("PATCH", `/api/quellen/${id}`, e)).status).toBe(400);
    expect((await senden("PATCH", `/api/quellen/${id}`, { name: "Annas Post" })).status).toBe(200);
    await expect(
      c.t.sql.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test', true)`;
        await tx`update quellen set aktion = 'gelesen' where id = ${id}`;
      }),
    ).rejects.toThrow(/quellen_gmail_nur_lesend/);
  });

  it("nennt Schlüssel und Tokens nirgends und Personen ohne Anbindung nicht im Protokoll", async () => {
    const texte = [await (await einrichten()).text(), await (await verbinden(anna, "alle")).text()];
    c.google.einliefern(anna, c.google.rawEmail(1));
    await abrufen();
    c.google.stand.schluesselWeg = true;
    await abrufen();
    await abgleichen();
    expect(await fehler()).toEqual([expect.stringMatching(/Schlüssel/)]);
    texte.push(await (await senden("GET", "/api/quellen")).text(), JSON.stringify(await laden()));
    const audit = JSON.stringify(await c.t.sql`select * from audit_log`);
    const [z] = await c.t.sql`select ciphertext from firmenzugaenge`;
    for (const text of [...texte, audit, (z!.ciphertext as Buffer).toString("latin1")]) {
      expect(text).not.toMatch(/token-google|PRIVATE KEY|"ciphertext"|Klartext von Google/);
      expect(text).not.toContain(KEY_SNIPPET);
    }
    expect(audit).toContain("firmenzugaenge");
    expect(audit).not.toMatch(/Bernd|bernd@|gid-bernd|admin@/);
  });

  it("meldet neue und verschwundene Konten und ruft ein verschwundenes nicht mehr ab", async () => {
    await einrichten();
    await verbinden("bernd@firma.example", "alle");
    c.google.stand.users = [c.google.stand.users[0]!, testGoogleUser("clara", "Clara")];
    expect((await abgleichen()).status).toBe(200);
    expect(await postfach("clara@firma.example")).toMatchObject({ gesehen: false, ordner: [], alleOrdner: null });
    expect((await postfach("bernd@firma.example")).verschwundenAm).not.toBeNull();
    c.google.einliefern("bernd@firma.example", c.google.rawEmail(1));
    await abrufen();
    expect(await anzahl("mails")).toBe(0);
    expect(await fehler()).toEqual(["Das Postfach gibt es bei Google Workspace nicht mehr"]);
  });

  it("folgt einer neuen Adresse, ohne von vorn abzurufen", async () => {
    await einrichten();
    c.google.einliefern(anna, c.google.rawEmail(1));
    await verbinden(anna, "alle");
    await abrufen();
    c.google.stand.users[0] = { ...c.google.stand.users[0]!, primaryEmail: "anna.neu@firma.example" };
    c.google.postfaecher.set("anna.neu@firma.example", c.google.postfaecher.get(anna)!);
    await abgleichen();
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 0, doppelt: 0, fehler: null }]);
    expect((await c.t.sql`select name from quellen`)[0]!.name).toBe("anna.neu@firma.example (alle Ordner)");
  });

  it("wechselt die Domain nicht unter angebundenen Postfächern; entfernen geht erst danach", async () => {
    await einrichten();
    await verbinden(anna, "alle");
    c.google.stand.admins.add("chef@andere.example");
    c.google.postfach("chef@andere.example");
    const wechsel = await einrichten({ admin: "Chef@andere.example" });
    expect([wechsel.status, (await wechsel.json()).fehler]).toEqual([409, expect.stringContaining("„firma.example“")]);
    expect((await senden("DELETE", zugang)).status).toBe(409);
    const id = (await c.t.sql`select id from quellen`)[0]!.id as string;
    expect((await senden("POST", `/api/quellen/${id}/deaktivieren`)).status).toBe(200);
    expect((await senden("DELETE", zugang)).status).toBe(204);
    expect((await senden("POST", `/api/quellen/${id}/aktivieren`)).status).toBe(409);
    expect((await senden("DELETE", zugang)).status).toBe(404);
  });

  it("beschreibt den Zugang in der Verfahrensdokumentation ohne Namen der nicht angebundenen", async () => {
    await einrichten();
    await verbinden(anna, "alle");
    const doku = await (await senden("GET", "/api/verfahrensdoku")).text();
    expect(doku).toContain("Die Postfächer der Firma in Google Workspace (Domain firma.example)");
    expect(doku).toContain("3 Postfächer; angebunden: 1 (Liste unten), nicht angebunden und nicht archiviert: 2");
    expect(doku).toContain("Papierkorb");
    expect(doku).not.toMatch(/Microsoft 365|bernd@|Bernd/);
  });

  it("nimmt keine Mail aus dem Archiv zurück, denn Belegt darf hier nur lesen", async () => {
    await einrichten();
    c.google.einliefern(anna, c.google.rawEmail(1));
    await verbinden(anna, "alle");
    await abrufen();
    const [q] = (await (await c.senden("GET", "/api/quellen")).json()) as { id: string; ablage: boolean }[];
    // Danach bietet die Oberfläche Postfächer als Ziel an (MailReturn.tsx)
    expect(q!.ablage).toBe(false);
    const id = (await c.t.sql`select dokument_id from mails`)[0]!.dokument_id as string;
    c.google.stand.anfragen.length = 0;
    const r = await c.senden("POST", `/api/dokumente/${id}/zuruecklegen`, { quelleId: q!.id, ordner: "archiv" });
    expect([r.status, (await r.json()).fehler]).toEqual([409, expect.stringContaining("nur lesen")]);
    expect(c.google.stand.anfragen).toEqual([]);
    expect(await c.t.sql`select 1 from zurueckgelegte_mails`).toHaveLength(0);
  });

  it("zeigt Mitarbeitern ihre eigenen Mails auch von hier und gibt Originale mit Blindkopien nur dem Absender", async () => {
    await einrichten();
    c.google.einliefern(
      anna,
      Buffer.from(
        [
          `From: Anna <${anna}>`,
          "To: bernd@firma.example",
          "Bcc: blind@example.net",
          "Subject: Angebot",
          "",
          "Text",
          "",
        ].join("\r\n"),
      ),
      ["SENT"],
    );
    await verbinden(anna, "alle");
    await abrufen();
    const mitarbeiter = (adresse: string) =>
      zugangAnlegen(c.t, c.inhaber, `konto-${adresse}`, {
        rolle: "mitarbeiter",
        recht: "lesen",
        sichtbereich: { mailadressen: [adresse], nurEigeneMails: true },
      });
    const [absender, empfaenger, fremd] = [
      await mitarbeiter(anna),
      await mitarbeiter("bernd@firma.example"),
      await mitarbeiter("info@firma.example"),
    ];
    const id = (await c.t.sql`select dokument_id from mails`)[0]!.dokument_id as string;
    const status = async (pfad: string, cookie: string) => (await c.t.anfrage(pfad, {}, cookie)).status;
    const beides = async (cookie: string) => [
      await status(`/api/dokumente/${id}`, cookie),
      await status(`/api/dokumente/${id}/datei`, cookie),
    ];
    expect(await beides(c.inhaber)).toEqual([200, 200]);
    expect(await beides(absender!)).toEqual([200, 200]);
    expect(await beides(empfaenger!)).toEqual([200, 403]);
    expect(await beides(fremd!)).toEqual([404, 404]);
    const headers = { authorization: `Bearer ${await tokenAnlegen(c.t, c.inhaber, "lesen")}` };
    expect((await c.t.anfrage(`/api/dokumente/${id}/datei`, { headers })).status).toBe(403);
    const text = await (await c.t.anfrage(`/api/dokumente/${id}/mail`, {}, empfaenger)).text();
    expect(text).toContain("Angebot");
    expect(text).not.toContain("blind@example.net");
  });
});
