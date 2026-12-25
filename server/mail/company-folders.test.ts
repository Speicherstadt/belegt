import { beforeEach, describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { alleAbrufen } from "./abruf.ts";
import { companyTest } from "./test-company.ts";

const ANNA = "anna@firma.example";

/* Ein Postfach der Firma mit allen Ordnern (all-folders.ts), gegen Postgres und ein nachgebautes Microsoft */
describe.skipIf(!testDatenbankUrl)("Firmenpostfach mit allen Ordnern", () => {
  const c = companyTest();
  const { senden, einrichten, postfach, verbinden, abrufen, anzahl } = c;
  let nummer = 0;

  const anlegen = (...pfade: string[]) => {
    for (const p of pfade) c.ms.postfach(ANNA, { gesendet: p });
  };
  const einliefern = (ordner: string, roh = c.ms.mailRoh(++nummer)) => c.ms.einliefern(ANNA, roh, ordner);
  const konto = () => c.ms.postfach(ANNA, { gesendet: "" }).ordner;
  const quelle = async (alle = true) => (await c.t.sql`select * from quellen where alle_ordner = ${alle}`)[0]!;
  const ergebnis = async () => Object.values(await abrufen()).map((r) => [r.neu, r.doppelt, r.fehler]);
  const ordner = async () => {
    const res = await senden("GET", `/api/quellen/${(await quelle()).id}/abgerufene-ordner`);
    return ((await res.json()) as { ordner: { ordner: string; stand: string; fehler: string | null }[] }).ordner;
  };

  beforeEach(async () => {
    await einrichten();
  });

  it("archiviert Unterordner und eigene Ordner als eine Quelle und nimmt aus, was keine Mails fürs Archiv hat", async () => {
    anlegen(
      "INBOX/Rechnungen",
      "Kunden/Muster",
      "Entwürfe",
      "Gelöschte Elemente",
      "Gelöschte Elemente/Alt",
      "Kalender",
    );
    for (const p of konto().keys()) einliefern(p);
    const res = await verbinden(ANNA, "alle");
    expect([res.status, await res.json()]).toEqual([201, { ordner: "alle" }]);
    expect(await postfach(ANNA)).toMatchObject({ ordner: [], alleOrdner: "aktiv", deaktiviert: [] });
    expect(await ergebnis()).toEqual([[4, 0, null]]);
    expect(await anzahl("quellen")).toBe(1);
    expect((await quelle()).name).toBe("anna@firma.example (alle Ordner)");
    expect((await ordner()).map((o) => [o.ordner, o.stand])).toEqual([
      ["INBOX", "abgerufen"],
      ["Entwürfe", "ausgenommen"],
      ["Gelöschte Elemente", "ausgenommen"],
      ["Gelöschte Elemente/Alt", "ausgenommen"],
      ["Gesendete Elemente", "abgerufen"],
      ["INBOX/Rechnungen", "abgerufen"],
      ["Kalender", "ausgenommen"],
      ["Kunden/Muster", "abgerufen"],
    ]);
    // Ein zweiter Abruf holt nichts noch einmal, ein neuer Ordner kommt von selbst dazu
    expect(await ergebnis()).toEqual([[0, 0, null]]);
    anlegen("Kunden/Neu");
    einliefern("Kunden/Neu");
    expect(await ergebnis()).toEqual([[1, 0, null]]);
  });

  it("macht aus verschobenen Mails keine Dublette; umbenannte und gelöschte Ordner sind kein Fehler", async () => {
    anlegen("Projekt", "Weg");
    const roh = c.ms.mailRoh(++nummer);
    const uid = einliefern("INBOX", roh);
    einliefern("Projekt");
    einliefern("Weg");
    await verbinden(ANNA, "alle");
    expect(await ergebnis()).toEqual([[3, 0, null]]);
    konto().get("INBOX")!.mails.delete(uid);
    einliefern("Projekt", roh);
    expect(await ergebnis()).toEqual([[0, 1, null]]);
    konto().set("Projekt neu", konto().get("Projekt")!);
    konto().delete("Projekt");
    konto().delete("Weg");
    expect(await ergebnis()).toEqual([[0, 2, null]]);
    expect(await ergebnis()).toEqual([[0, 0, null]]);
    expect(await anzahl("mails")).toBe(3);
    expect((await ordner()).map((o) => o.ordner)).toEqual(["INBOX", "Gesendete Elemente", "Projekt neu"]);
  });

  it("holt bei einem Fehler in einem Ordner die übrigen und nennt ihn nur dem Inhaber", async () => {
    anlegen("Arztbriefe", "Zuletzt");
    einliefern("Arztbriefe");
    einliefern("Zuletzt");
    await verbinden(ANNA, "alle");
    const { ordnerFehler } = c.ms.postfach(ANNA, { gesendet: "" });
    ordnerFehler.set("Arztbriefe", Object.assign(new Error("Command failed"), { responseText: "Arztbriefe kaputt" }));
    expect(await ergebnis()).toEqual([[1, 0, "1 von 4 Ordnern nicht abgerufen. Command failed"]]);
    expect((await ordner()).filter((o) => o.fehler)).toEqual([
      { ordner: "Arztbriefe", stand: "abgerufen", fehler: "Command failed" },
    ]);
    expect((await quelle()).letzter_erfolg).toBeNull();
    ordnerFehler.clear();
    expect(await ergebnis()).toEqual([[1, 0, null]]);
    expect((await ordner()).filter((o) => o.fehler)).toEqual([]);
    expect(JSON.stringify(await c.t.sql`select * from audit_log`)).not.toContain("Arztbriefe");
  });

  it("übergeht einen Ordner, der während des Abrufs verschwindet, und behält den Stand bei unvollständiger Liste", async () => {
    anlegen("Kurz");
    einliefern("INBOX");
    await verbinden(ANNA, "alle");
    const mitListe = (aendern: (liste: { pfad: string; ausgenommen: boolean }[]) => typeof liste) =>
      alleAbrufen(
        c.t,
        c.t.schluessel,
        async (z) => {
          const p = await c.ms.oeffnen(z);
          return {
            ...p,
            alleOrdner: { ...p.alleOrdner!, auflisten: async () => aendern(await p.alleOrdner!.auflisten()) },
          };
        },
        { abfragen: c.ms.abfragen },
      );
    const [r] = Object.values(
      await mitListe((l) => {
        konto().delete("Kurz");
        return l;
      }),
    );
    expect([r!.neu, r!.fehler]).toEqual([1, null]);
    const [leer] = Object.values(await mitListe(() => []));
    expect(leer!.fehler).toBe("Die Ordnerliste ist unvollständig");
    expect(await ergebnis()).toEqual([[0, 0, null]]);
  });

  it("lässt einzeln angebundene Ordner ihrer Quelle, bis die deaktiviert ist", async () => {
    anlegen("Kunden");
    await verbinden(ANNA, ["posteingang"]);
    einliefern("INBOX");
    einliefern("Kunden");
    await verbinden(ANNA, "alle");
    expect((await ergebnis()).map((r) => r[0])).toEqual([1, 1]);
    expect((await ordner())[0]).toMatchObject({ ordner: "INBOX", stand: "eigene_quelle" });
    await senden("POST", `/api/quellen/${(await quelle(false)).id}/deaktivieren`);
    einliefern("INBOX");
    expect(await ergebnis()).toEqual([[1, 1, null]]);
    // „Alle Ordner“ umfasst jeden: weder ein zweites Mal noch einzeln dazu
    await Promise.all([verbinden(ANNA, "alle"), verbinden(ANNA, "alle"), verbinden(ANNA)]);
    expect(await anzahl("quellen")).toBe(2);
  });

  it("nennt beim Anbinden nur Ordner, die es abruft, nicht einen schon angebundenen, aber deaktivierten", async () => {
    await verbinden(ANNA, ["posteingang"]);
    await senden("POST", `/api/quellen/${(await quelle(false)).id}/deaktivieren`);
    const res = await verbinden(ANNA, ["posteingang", "gesendet"]);
    expect([res.status, await res.json()]).toEqual([201, { ordner: ["Gesendete Elemente"] }]);
  });

  it("wechselt von allen zurück auf einzelne Ordner, sobald „alle Ordner“ deaktiviert ist, und wieder zurück", async () => {
    anlegen("Kunden");
    await verbinden(ANNA, "alle");
    const { id } = await quelle();
    await senden("POST", `/api/quellen/${id}/deaktivieren`);
    // Noch einmal „alle“ legt nichts an und sagt, was zu tun ist
    const nochmal = await verbinden(ANNA, "alle");
    expect([nochmal.status, (await nochmal.json()).fehler]).toEqual([409, expect.stringContaining("Aktiviere")]);
    const res = await verbinden(ANNA, ["posteingang"]);
    expect([res.status, await res.json()]).toEqual([201, { ordner: ["INBOX"] }]);
    einliefern("INBOX");
    einliefern("Kunden");
    expect(await ergebnis()).toEqual([[1, 0, null]]);
    expect(await postfach(ANNA)).toMatchObject({ ordner: ["INBOX"], alleOrdner: "deaktiviert" });

    // Wieder eingeschaltet: der Posteingang bleibt bei seiner Quelle, die übrigen Ordner kommen nach
    await senden("POST", `/api/quellen/${id}/aktivieren`);
    expect((await ergebnis()).toSorted()).toEqual([
      [0, 0, null],
      [1, 0, null],
    ]);
    expect((await ordner())[0]).toMatchObject({ ordner: "INBOX", stand: "eigene_quelle" });
    // Solange „alle Ordner“ läuft, kommt kein einzelner dazu
    await verbinden(ANNA, ["gesendet"]);
    expect(await anzahl("quellen")).toBe(2);
    await senden("POST", `/api/quellen/${(await quelle(false)).id}/deaktivieren`);
    const einzeln = await verbinden(ANNA, ["posteingang"]);
    expect(einzeln.status).toBe(201);
    einliefern("INBOX");
    expect(await ergebnis()).toEqual([[1, 1, null]]);
    expect(await anzahl("mails")).toBe(3);
  });

  it("zeigt den alten Fehler eines Ordners nicht mehr, wenn ihn eine eigene Quelle abruft", async () => {
    await verbinden(ANNA, "alle");
    const { id } = await quelle();
    const { ordnerFehler } = c.ms.postfach(ANNA, { gesendet: "" });
    ordnerFehler.set("Gesendete Elemente", new Error("Command failed"));
    await abrufen();
    expect((await ordner()).filter((o) => o.fehler)).toHaveLength(1);
    ordnerFehler.clear();
    await senden("POST", `/api/quellen/${id}/deaktivieren`);
    await verbinden(ANNA, ["gesendet"]);
    await senden("POST", `/api/quellen/${id}/aktivieren`);
    expect((await ordner()).find((o) => o.ordner === "Gesendete Elemente")).toEqual({
      ordner: "Gesendete Elemente",
      stand: "eigene_quelle",
      fehler: null,
    });
  });

  it("ruft auch einen Ordner ab, dessen Pfad für einen Index der Datenbank zu lang ist", async () => {
    // Zufällig, damit Postgres ihn nicht klein komprimiert
    const teil = () =>
      Array.from({ length: 250 }, () => String.fromCharCode(0x4e00 + Math.floor(Math.random() * 20_000))).join("");
    const lang = [teil(), teil(), teil(), teil()].join("/");
    anlegen(lang);
    einliefern(lang);
    einliefern("INBOX");
    await verbinden(ANNA, "alle");
    expect(await ergebnis()).toEqual([[2, 0, null]]);
    expect(await ergebnis()).toEqual([[0, 0, null]]);
    expect((await ordner()).map((o) => o.ordner)).toContain(lang);
    // Eine Aktion lässt sich dort nicht vormerken: ein sichtbarer Fehler an diesem Ordner, die übrigen laufen weiter
    await senden("POST", `/api/quellen/${(await quelle()).id}/aktion`, { aktion: "gelesen" });
    einliefern(lang);
    einliefern("INBOX");
    expect(await ergebnis()).toEqual([[2, 0, expect.stringMatching(/^1 von 3 Ordnern nicht abgerufen\. /)]]);
    expect((await ordner()).filter((o) => o.fehler).map((o) => o.ordner)).toEqual([lang]);
  });

  it("holt in Abschnitten: Nach einem kommt das nächste Postfach, der nächste Abruf macht genau dort weiter", async () => {
    anlegen("Kunden");
    for (const ordner of ["INBOX", "INBOX", "Kunden", "Kunden"]) einliefern(ordner);
    await verbinden(ANNA, "alle");
    const abschnitt = async () =>
      Object.values(
        await alleAbrufen(c.t, c.t.schluessel, c.ms.oeffnen, { abfragen: c.ms.abfragen, abschnittMs: 0 }),
      ).map((r) => [r.neu, r.doppelt, r.fehler, r.unfertig ?? false]);
    expect(await abschnitt()).toEqual([[1, 0, null, true]]);
    expect(await abschnitt()).toEqual([[1, 0, null, true]]);
    expect(await abschnitt()).toEqual([[1, 0, null, true]]);
    expect((await quelle()).letzter_fehler).toBeNull();
    expect(await abschnitt()).toEqual([[1, 0, null, false]]);
    expect(await abschnitt()).toEqual([[0, 0, null, false]]);
    expect(await anzahl("mails")).toBe(4);
  });

  it("holt ohne Abschnitte zu Ende, wenn der Server bei jeder Sitzung neu nummeriert", async () => {
    anlegen("Kunden");
    for (const ordner of ["INBOX", "INBOX", "Kunden", "Kunden"]) einliefern(ordner);
    await verbinden(ANNA, "alle");
    const abschnitt = async () => {
      for (const o of konto().values()) o.uidValidity++;
      const [r] = Object.values(
        await alleAbrufen(c.t, c.t.schluessel, c.ms.oeffnen, { abfragen: c.ms.abfragen, abschnittMs: 0 }),
      );
      return [r!.fehler, r!.unfertig ?? false];
    };
    expect(await abschnitt()).toEqual([null, true]);
    // Sonst finge jeder Abschnitt von vorn an, und der Worker machte ohne Pause weiter
    expect(await abschnitt()).toEqual([null, false]);
    expect(await anzahl("mails")).toBe(4);
    expect(await abschnitt()).toEqual([null, false]);
  });

  it("hört auf, sobald es deaktiviert ist, auch zwischen zwei Ordnern, und sagt es in der Liste", async () => {
    anlegen("Kunden");
    for (const o of ["INBOX", "Kunden"]) einliefern(o);
    await verbinden(ANNA, "alle");
    const { id } = await quelle();
    const lauf = await alleAbrufen(
      c.t,
      c.t.schluessel,
      async (z) => {
        const p = await c.ms.oeffnen(z);
        const oeffnen = async (pfad: string) => {
          if (pfad === "Kunden") await senden("POST", `/api/quellen/${id}/deaktivieren`);
          return p.alleOrdner!.oeffnen(pfad);
        };
        return { ...p, alleOrdner: { ...p.alleOrdner!, oeffnen } };
      },
      { abfragen: c.ms.abfragen },
    );
    expect(Object.values(lauf)[0]).toMatchObject({ neu: 1, fehler: null, deaktiviert: true });
    expect((await postfach(ANNA)).alleOrdner).toBe("deaktiviert");
    expect((await ordner()).every((o) => !o.fehler)).toBe(true);
    await senden("POST", `/api/quellen/${id}/aktivieren`);
    expect(await ergebnis()).toEqual([[1, 0, null]]);
  });

  it("verschiebt nach dem Abholen aus jedem Ordner, aber nicht endlos im Zielordner", async () => {
    anlegen("Kunden", "Archiviert");
    einliefern("Kunden");
    einliefern("INBOX");
    await verbinden(ANNA, "alle");
    const { id } = await quelle();
    const res = await senden("POST", `/api/quellen/${id}/aktion`, {
      aktion: "verschieben",
      ziel: "Archiviert",
      warteStunden: 24,
      nachSperre: false,
      loeschenBestaetigt: false,
    });
    expect(res.status).toBe(200);
    for (const _ of [1, 2, 3]) await abrufen();
    expect(c.ms.postfach(ANNA, { gesendet: "" }).aufrufe).toHaveLength(2);
    expect([...konto().get("Archiviert")!.mails.keys()]).toEqual([1, 2]);
    expect(await anzahl("mails")).toBe(2);
  });

  it("lässt den Ordner einer solchen Quelle nicht ändern und die Ordnerliste nur den Inhaber sehen", async () => {
    await verbinden(ANNA, "alle");
    const { id } = await quelle();
    const res = await senden("PATCH", `/api/quellen/${id}`, { ordner: "Kunden" });
    expect([res.status, (await res.json()).fehler]).toEqual([400, expect.stringContaining("mit allen Ordnern")]);
    expect((await senden("PATCH", `/api/quellen/${id}`, { name: "Anna" })).status).toBe(200);
    expect((await c.t.anfrage(`/api/quellen/${id}/abgerufene-ordner`, {})).status).toBe(401);
    expect((await senden("GET", "/api/quellen/x/abgerufene-ordner")).status).toBe(404);
  });

  it("nennt in der Verfahrensdokumentation „alle Ordner“ und keine Namen von Ordnern", async () => {
    anlegen("Privat");
    await verbinden(ANNA, "alle");
    await abrufen();
    const doku = await (await senden("GET", "/api/verfahrensdoku")).text();
    expect(doku).toContain("auf outlook.office365.com, alle Ordner; nach dem Abholen");
    expect(doku).toContain("angebunden: 1 (Liste unten)");
    expect(doku).not.toContain("Privat");
  });

  it("hält eine Mail, die der Server ohne Inhalt liefert, am Postfach sichtbar und holt sie später nach", async () => {
    anlegen("Kunden");
    const uid = einliefern("Kunden");
    einliefern("Kunden");
    einliefern("INBOX");
    const mail = konto().get("Kunden")!.mails.get(uid)!;
    c.ms.postfach(ANNA, { gesendet: "" }).ohneInhalt.add(mail);
    await verbinden(ANNA, "alle");
    const lauf = async () => Object.values(await abrufen()).map((r) => [r.neu, r.doppelt, r.fehler, r.refused ?? 0]);
    const sichtbar = async () => (await (await senden("GET", "/api/quellen")).json())[0].refusedMails;
    expect(await lauf()).toEqual([[2, 0, null, 1]]);
    expect(await lauf()).toEqual([[0, 0, null, 1]]);
    expect(await sichtbar()).toBe(1);
    c.ms.postfach(ANNA, { gesendet: "" }).ohneInhalt.clear();
    expect(await lauf()).toEqual([[1, 0, null, 0]]);
    expect(await sichtbar()).toBe(0);
    expect(await anzahl("mails")).toBe(3);
  });

  it("hält an, wenn der Server viele Mails ohne Inhalt liefert, statt sich alle zu merken", async () => {
    const kaputt = c.ms.postfach(ANNA, { gesendet: "" }).ohneInhalt;
    for (const _ of Array.from({ length: 105 })) kaputt.add(konto().get("INBOX")!.mails.get(einliefern("INBOX"))!);
    await verbinden(ANNA, "alle");
    const [r] = Object.values(await abrufen());
    expect(r).toMatchObject({ refused: 100, fehler: expect.stringContaining("ohne Inhalt") });
    kaputt.clear();
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 105, fehler: null }]);
  });
});
