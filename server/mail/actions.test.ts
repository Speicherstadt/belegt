import { writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { abrufen } from "./abruf.ts";
import { MAX_ATTEMPTS, runMailboxActions } from "./run-actions.ts";
import { mailRoh, testPostfaecher } from "./test-postfach.ts";

/*
 * Aktionen nach dem Abholen über IMAP, gegen einen nachgebauten Server (test-postfach.ts): jede Aktion erst nach der
 * Archivierung, idempotent, mit Protokoll, Fehlern und Wiederholung. Löschen steht in actions-deletion.test.ts.
 */
describe.skipIf(!testDatenbankUrl)("Aktionen im Postfach über IMAP", () => {
  const p = testPostfaecher();
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const request = (path: string, init: RequestInit = {}) => t.anfrage(path, init, cookie);
  const json = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  async function source(user: string) {
    const res = await request(
      "/api/quellen",
      json({ name: user, host: "imap.example.org", benutzer: user, passwort: "geheim-123" }),
    );
    const { id } = (await res.json()) as { id: string };
    await t.abrufeAbwarten(id);
    return id;
  }
  const configure = (id: string, action: Record<string, unknown>) => request(`/api/quellen/${id}/aktion`, json(action));
  const pollMailbox = async (id: string) => (await request(`/api/quellen/${id}/abrufen`, { method: "POST" })).json();
  const runActions = (id: string, now = new Date()) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, p.oeffnen, { now });
  const entries = (id: string) =>
    t.sql`select status, versuche, uid::int, uid_validity::int as "uidValidity", letzter_fehler as fehler
            from postfach_mails where quelle_id = ${id} order by uid_validity, uid`;
  const readActionLog = (id: string) =>
    t.sql`select aktion, ergebnis, meldung, uid::int, ziel from postfach_aktionen where quelle_id = ${id}
           order by zeit, id`;

  beforeAll(async () => {
    t = await testApp({ oeffnen: p.oeffnen });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("tut ohne eingestellte Aktion nichts im Postfach und merkt nichts vor", async () => {
    const id = await source("keine@example.org");
    p.einliefern("keine@example.org", mailRoh(1, "keine"));
    expect(await pollMailbox(id)).toEqual({ neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(await entries(id)).toEqual([]);
    expect(p.konto("keine@example.org").aufrufe).toEqual([]);
  });

  it("markiert erst nach der Archivierung als gelesen, einmal, und protokolliert es", async () => {
    const id = await source("gelesen@example.org");
    expect((await configure(id, { aktion: "gelesen" })).status).toBe(200);
    p.einliefern("gelesen@example.org", mailRoh(1, "gelesen"));
    p.einliefern("gelesen@example.org", mailRoh(2, "gelesen"));
    // Vor dem Abruf gibt es nichts zu tun, auch nicht für die Mails im Postfach
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    await pollMailbox(id);
    // Vorgemerkt sind nur Mails, deren Dokument im Archiv liegt
    const [archived] = await t.sql`select count(*)::int as n from postfach_mails pm
                                   join dokumente d on d.id = pm.dokument_id and d.sha256 = pm.sha256
                                   join mails m on m.dokument_id = d.id where pm.quelle_id = ${id}`;
    expect(archived!.n).toBe(2);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 2, entfallen: 0, fehler: 0 });
    expect(p.konto("gelesen@example.org").aufrufe).toEqual(["flagge 1 \\Seen", "flagge 2 \\Seen"]);
    // Ein zweiter Lauf und ein zweiter Abruf ändern nichts mehr
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(await pollMailbox(id)).toEqual({ neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.konto("gelesen@example.org").aufrufe).toHaveLength(2);
    expect(await entries(id)).toMatchObject([
      { status: "erledigt", uid: 1 },
      { status: "erledigt", uid: 2 },
    ]);
    expect(await readActionLog(id)).toEqual([
      { aktion: "gelesen", ergebnis: "ausgefuehrt", meldung: null, uid: 1, ziel: null },
      { aktion: "gelesen", ergebnis: "ausgefuehrt", meldung: null, uid: 2, ziel: null },
    ]);
    const audit = await t.sql`select actor from audit_log where table_name = 'postfach_aktionen'`;
    expect(audit.map((a) => a.actor)).toEqual(["system:imap:gelesen@example.org", "system:imap:gelesen@example.org"]);
  });

  it("markiert mit Flagge und nimmt eine Mail, die schon im Archiv lag, genauso", async () => {
    const id = await source("flagge@example.org");
    await configure(id, { aktion: "markieren" });
    // Dieselbe Mail kam vorher über einen Import ins Archiv: doppelt, Hash gleich, also darf die Aktion laufen
    const form = new FormData();
    form.append("datei", new File([mailRoh(1, "flagge")], "flagge.eml"));
    expect((await request("/api/mails", { method: "POST", body: form })).status).toBe(201);
    p.einliefern("flagge@example.org", mailRoh(1, "flagge"));
    expect(await pollMailbox(id)).toEqual({ neu: 0, doppelt: 1, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(p.konto("flagge@example.org").aufrufe).toEqual(["flagge 1 \\Flagged"]);
  });

  it("verschiebt nur in einen Ordner, den es gibt, und hält einen später fehlenden Ordner als Fehler fest", async () => {
    const user = "verschieben@example.org";
    const id = await source(user);
    const folders = await (await request(`/api/quellen/${id}/ordner`)).json();
    expect(folders).toEqual({ ordner: [{ id: "INBOX", pfad: "INBOX", papierkorb: false }] });
    const missing = await configure(id, { aktion: "verschieben", ziel: "Archiv" });
    expect(missing.status).toBe(400);
    expect((await missing.json()).fehler).toContain("Archiv");
    expect((await configure(id, { aktion: "verschieben" })).status).toBe(400);
    p.konto(user).ordner.set("Archiv", p.neuerOrdner());
    expect((await configure(id, { aktion: "verschieben", ziel: "Archiv" })).status).toBe(200);
    p.einliefern(user, mailRoh(1, "verschieben"));
    p.einliefern(user, mailRoh(2, "verschieben"));
    await pollMailbox(id);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 2, entfallen: 0, fehler: 0 });
    expect(p.konto(user).ordner.get("INBOX")!.mails.size).toBe(0);
    expect(p.konto(user).ordner.get("Archiv")!.mails.size).toBe(2);
    expect((await readActionLog(id))[0]).toMatchObject({
      aktion: "verschieben",
      ziel: "Archiv",
      ergebnis: "ausgefuehrt",
    });

    // Der Ordner verschwindet: Fehler festgehalten, begrenzt wiederholt, danach fehlgeschlagen
    p.konto(user).ordner.delete("Archiv");
    p.einliefern(user, mailRoh(3, "verschieben"));
    await pollMailbox(id);
    let now = new Date();
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 1 });
    expect((await entries(id))[2]).toMatchObject({
      status: "offen",
      versuche: 1,
      fehler: "Zielordner „Archiv“ gibt es nicht",
    });
    // Vor dem nächsten Versuch nichts
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    for (let i = 2; i <= MAX_ATTEMPTS; i++) {
      now = new Date(now.getTime() + 24 * 3_600_000);
      expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 1 });
    }
    expect((await entries(id))[2]).toMatchObject({ status: "fehlgeschlagen", versuche: MAX_ATTEMPTS });
    now = new Date(now.getTime() + 24 * 3_600_000);
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.konto(user).aufrufe).toHaveLength(2);
  });

  it("lässt eine Mail aus, die nicht mehr im Ordner liegt", async () => {
    const user = "weg@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    const uid = p.einliefern(user, mailRoh(1, "weg"));
    await pollMailbox(id);
    p.konto(user).ordner.get("INBOX")!.mails.delete(uid);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    expect(await readActionLog(id)).toMatchObject([
      { ergebnis: "entfallen", meldung: "Die Mail liegt nicht mehr im Ordner" },
    ]);
    expect(p.konto(user).aufrufe).toEqual([]);
  });

  it("adressiert nach einem Wechsel der UIDVALIDITY keine alte UID, sondern die neu zugeordnete Mail", async () => {
    const user = "uidvalidity@example.org";
    const id = await source(user);
    await configure(id, { aktion: "markieren" });
    p.einliefern(user, mailRoh(1, "uv"));
    p.einliefern(user, mailRoh(2, "uv"));
    await pollMailbox(id);
    // Der Server nummeriert neu: die alte UID 2 ist jetzt eine andere Mail
    p.konto(user).ordner.get("INBOX")!.mails.delete(1);
    p.neuNummerieren(user);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 2, fehler: 0 });
    expect(p.konto(user).aufrufe).toEqual([]);
    // Der nächste Abruf beginnt von vorn, erkennt die Mail als doppelt und merkt sie mit der neuen UID vor
    expect(await pollMailbox(id)).toEqual({ neu: 0, doppelt: 1, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(p.konto(user).aufrufe).toEqual(["flagge 1 \\Flagged"]);
    const renumbered = p.konto(user).ordner.get("INBOX")!.mails.get(1)!;
    expect(new TextDecoder().decode(renumbered.roh)).toContain("uv 2");
  });

  it("führt bei einem Speicherfehler keine Aktion aus", async () => {
    const user = "speicher@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    p.einliefern(user, mailRoh(1, "speicher"));
    const brokenStorage = {
      ...t.speicher,
      speichern: async () => {
        throw new Error("Platte voll");
      },
    };
    const result = await abrufen({ db: t.db, speicher: brokenStorage }, t.schluessel, id, p.oeffnen);
    expect(result).toEqual({ neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: "Platte voll" });
    expect(await entries(id)).toEqual([]);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.konto(user).aufrufe).toEqual([]);
  });

  it("führt keine Aktion aus, wenn das Original im Speicher nicht mehr zum Hash passt", async () => {
    const user = "hash@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    p.einliefern(user, mailRoh(1, "hash"));
    await pollMailbox(id);
    const [e] = await t.sql`select sha256 from postfach_mails where quelle_id = ${id}`;
    await writeFile(t.speicher.pfad(e!.sha256), "verändert");
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 1 });
    expect((await entries(id))[0]!.fehler).toContain("Original im Speicher nicht lesbar");
    expect(p.konto(user).aufrufe).toEqual([]);
  });

  it("wiederholt nach einem Verbindungsabbruch, ohne etwas doppelt zu tun", async () => {
    const user = "abbruch@example.org";
    const id = await source(user);
    await configure(id, { aktion: "markieren" });
    p.einliefern(user, mailRoh(1, "abbruch"));
    p.einliefern(user, mailRoh(2, "abbruch"));
    await pollMailbox(id);
    p.konto(user).schreibenFehler = 1;
    const now = new Date();
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 2 });
    // Die erste Aktion kommt beim Server an, dann bricht die Verbindung ab
    p.konto(user).abbruchNachAktion = true;
    const later = new Date(now.getTime() + 3_600_000);
    expect(await runActions(id, later)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 1 });
    // Markieren ist idempotent: der zweite Versuch setzt dieselbe Flagge noch einmal, sonst nichts
    expect(await runActions(id, new Date(later.getTime() + 3_600_000))).toEqual({
      ausgefuehrt: 1,
      entfallen: 0,
      fehler: 0,
    });
    expect(p.konto(user).aufrufe).toEqual(["flagge 1 \\Flagged", "flagge 2 \\Flagged", "flagge 1 \\Flagged"]);
    expect(await entries(id)).toMatchObject([{ status: "erledigt" }, { status: "erledigt" }]);
  });

  it("hört auf, sobald das Postfach deaktiviert ist, beim Abruf wie bei den Aktionen", async () => {
    const user = "aus@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    for (const n of [1, 2]) p.einliefern(user, mailRoh(n, "aus"));
    await pollMailbox(id);
    const schalten = (wie: string) => request(`/api/quellen/${id}/${wie}`, { method: "POST" });
    await runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, async (z) => {
      const box = await p.oeffnen(z);
      const flagge = async (uid: number, f: "\\Seen" | "\\Flagged") => {
        await box.bearbeiten!.flagge(uid, f);
        await schalten("deaktivieren");
      };
      return { ...box, bearbeiten: { ...box.bearbeiten!, flagge } };
    });
    expect(p.konto(user).aufrufe).toEqual(["flagge 1 \\Seen"]);
    p.einliefern(user, mailRoh(3, "aus"));
    const abruf = await request(`/api/quellen/${id}/abrufen`, { method: "POST" });
    expect([abruf.status, await abruf.json()]).toEqual([
      409,
      { fehler: "Dieses Postfach ist deaktiviert. Aktiviere es zuerst." },
    ]);
    // Wieder an: weiter, wo es war
    await schalten("aktivieren");
    expect(await pollMailbox(id)).toMatchObject({ neu: 1, doppelt: 0 });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 2, entfallen: 0, fehler: 0 });
  });

  it("lässt Offenes entfallen, wenn die Aktion abgeschaltet wird", async () => {
    const user = "abgeschaltet@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    p.einliefern(user, mailRoh(1, "ab"));
    await pollMailbox(id);
    expect((await configure(id, { aktion: "keine" })).status).toBe(200);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    expect(await readActionLog(id)).toMatchObject([{ aktion: "keine", ergebnis: "entfallen" }]);
    expect(p.konto(user).aufrufe).toEqual([]);
  });

  it("hält das Protokoll unveränderlich und die Kette intakt", async () => {
    await expect(t.sql`update postfach_aktionen set ergebnis = 'fehler'`).rejects.toThrow();
    await expect(t.sql`delete from postfach_aktionen`).rejects.toThrow();
    const res = await request(`/api/quellen/${await source("protokoll@example.org")}/aktionen`);
    expect(await res.json()).toEqual({
      stand: { offen: 0, erledigt: 0, entfallen: 0, fehlgeschlagen: 0 },
      eintraege: [],
      objektsperre: false,
    });
    // Ohne S3 mit Object Lock gäbe es nie eine Sperre: abgelehnt, statt nie zu löschen
    const withoutS3 = await configure(await source("ohne-s3@example.org"), {
      aktion: "loeschen",
      nachSperre: true,
      loeschenBestaetigt: true,
    });
    expect(withoutS3.status).toBe(400);
    expect(await (await request("/api/pruefung")).json()).toMatchObject({ ok: true, befunde: [] });
  });
});
