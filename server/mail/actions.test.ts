import { writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { pollMailbox } from "./polling.ts";
import { MAX_ATTEMPTS, runMailboxActions } from "./run-actions.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

/*
 * Aktionen nach dem Abholen über IMAP, gegen einen nachgebauten Server (test-mailboxes.ts): jede Aktion erst nach der
 * Archivierung, idempotent, mit Protokoll, Fehlern und Wiederholung. Löschen steht in actions-deletion.test.ts.
 */
describe.skipIf(!testDatenbankUrl)("Aktionen im Postfach über IMAP", () => {
  const p = createTestMailboxes();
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
  const pollByRequest = async (id: string) => (await request(`/api/quellen/${id}/abrufen`, { method: "POST" })).json();
  const runActions = (id: string, now = new Date()) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, p.openMailbox, { now });
  const entries = (id: string) =>
    t.sql`select status, versuche, uid::int, uid_validity::int as "uidValidity", letzter_fehler as fehler
            from postfach_mails where quelle_id = ${id} order by uid_validity, uid`;
  const readActionLog = (id: string) =>
    t.sql`select aktion, ergebnis, meldung, uid::int, ziel from postfach_aktionen where quelle_id = ${id}
           order by zeit, id`;

  beforeAll(async () => {
    t = await testApp({ openMailbox: p.openMailbox });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("tut ohne eingestellte Aktion nichts im Postfach und merkt nichts vor", async () => {
    const id = await source("keine@example.org");
    p.deliver("keine@example.org", rawEmail(1, "keine"));
    expect(await pollByRequest(id)).toEqual({ neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(await entries(id)).toEqual([]);
    expect(p.getAccount("keine@example.org").writes).toEqual([]);
  });

  it("markiert erst nach der Archivierung als gelesen, einmal, und protokolliert es", async () => {
    const id = await source("gelesen@example.org");
    expect((await configure(id, { aktion: "gelesen" })).status).toBe(200);
    p.deliver("gelesen@example.org", rawEmail(1, "gelesen"));
    p.deliver("gelesen@example.org", rawEmail(2, "gelesen"));
    // Vor dem Abruf gibt es nichts zu tun, auch nicht für die Mails im Postfach
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    await pollByRequest(id);
    // Vorgemerkt sind nur Mails, deren Dokument im Archiv liegt
    const [archived] = await t.sql`select count(*)::int as n from postfach_mails pm
                                   join dokumente d on d.id = pm.dokument_id and d.sha256 = pm.sha256
                                   join mails m on m.dokument_id = d.id where pm.quelle_id = ${id}`;
    expect(archived!.n).toBe(2);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 2, entfallen: 0, fehler: 0 });
    expect(p.getAccount("gelesen@example.org").writes).toEqual(["flagge 1 \\Seen", "flagge 2 \\Seen"]);
    // Ein zweiter Lauf und ein zweiter Abruf ändern nichts mehr
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(await pollByRequest(id)).toEqual({ neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.getAccount("gelesen@example.org").writes).toHaveLength(2);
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
    form.append("datei", new File([rawEmail(1, "flagge")], "flagge.eml"));
    expect((await request("/api/mails", { method: "POST", body: form })).status).toBe(201);
    p.deliver("flagge@example.org", rawEmail(1, "flagge"));
    expect(await pollByRequest(id)).toEqual({ neu: 0, doppelt: 1, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(p.getAccount("flagge@example.org").writes).toEqual(["flagge 1 \\Flagged"]);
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
    p.getAccount(user).folders.set("Archiv", p.createFolder());
    expect((await configure(id, { aktion: "verschieben", ziel: "Archiv" })).status).toBe(200);
    p.deliver(user, rawEmail(1, "verschieben"));
    p.deliver(user, rawEmail(2, "verschieben"));
    await pollByRequest(id);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 2, entfallen: 0, fehler: 0 });
    expect(p.getAccount(user).folders.get("INBOX")!.messages.size).toBe(0);
    expect(p.getAccount(user).folders.get("Archiv")!.messages.size).toBe(2);
    expect((await readActionLog(id))[0]).toMatchObject({
      aktion: "verschieben",
      ziel: "Archiv",
      ergebnis: "ausgefuehrt",
    });

    // Der Ordner verschwindet: Fehler festgehalten, begrenzt wiederholt, danach fehlgeschlagen
    p.getAccount(user).folders.delete("Archiv");
    p.deliver(user, rawEmail(3, "verschieben"));
    await pollByRequest(id);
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
    expect(p.getAccount(user).writes).toHaveLength(2);
  });

  it("lässt eine Mail aus, die nicht mehr im Ordner liegt", async () => {
    const user = "weg@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    const uid = p.deliver(user, rawEmail(1, "weg"));
    await pollByRequest(id);
    p.getAccount(user).folders.get("INBOX")!.messages.delete(uid);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    expect(await readActionLog(id)).toMatchObject([
      { ergebnis: "entfallen", meldung: "Die Mail liegt nicht mehr im Ordner" },
    ]);
    expect(p.getAccount(user).writes).toEqual([]);
  });

  it("adressiert nach einem Wechsel der UIDVALIDITY keine alte UID, sondern die neu zugeordnete Mail", async () => {
    const user = "uidvalidity@example.org";
    const id = await source(user);
    await configure(id, { aktion: "markieren" });
    p.deliver(user, rawEmail(1, "uv"));
    p.deliver(user, rawEmail(2, "uv"));
    await pollByRequest(id);
    // Der Server nummeriert neu: die alte UID 2 ist jetzt eine andere Mail
    p.getAccount(user).folders.get("INBOX")!.messages.delete(1);
    p.renumber(user);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 2, fehler: 0 });
    expect(p.getAccount(user).writes).toEqual([]);
    // Der nächste Abruf beginnt von vorn, erkennt die Mail als doppelt und merkt sie mit der neuen UID vor
    expect(await pollByRequest(id)).toEqual({ neu: 0, doppelt: 1, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(p.getAccount(user).writes).toEqual(["flagge 1 \\Flagged"]);
    const renumbered = p.getAccount(user).folders.get("INBOX")!.messages.get(1)!;
    expect(new TextDecoder().decode(renumbered.raw)).toContain("uv 2");
  });

  it("führt bei einem Speicherfehler keine Aktion aus", async () => {
    const user = "speicher@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    p.deliver(user, rawEmail(1, "speicher"));
    const brokenStorage = {
      ...t.speicher,
      speichern: async () => {
        throw new Error("Platte voll");
      },
    };
    const result = await pollMailbox({ db: t.db, speicher: brokenStorage }, t.schluessel, id, p.openMailbox);
    expect(result).toEqual({ neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: "Platte voll" });
    expect(await entries(id)).toEqual([]);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.getAccount(user).writes).toEqual([]);
  });

  it("führt keine Aktion aus, wenn das Original im Speicher nicht mehr zum Hash passt", async () => {
    const user = "hash@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    p.deliver(user, rawEmail(1, "hash"));
    await pollByRequest(id);
    const [e] = await t.sql`select sha256 from postfach_mails where quelle_id = ${id}`;
    await writeFile(t.speicher.pfad(e!.sha256), "verändert");
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 1 });
    expect((await entries(id))[0]!.fehler).toContain("Original im Speicher nicht lesbar");
    expect(p.getAccount(user).writes).toEqual([]);
  });

  it("wiederholt nach einem Verbindungsabbruch, ohne etwas doppelt zu tun", async () => {
    const user = "abbruch@example.org";
    const id = await source(user);
    await configure(id, { aktion: "markieren" });
    p.deliver(user, rawEmail(1, "abbruch"));
    p.deliver(user, rawEmail(2, "abbruch"));
    await pollByRequest(id);
    p.getAccount(user).writeFailures = 1;
    const now = new Date();
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 2 });
    // Die erste Aktion kommt beim Server an, dann bricht die Verbindung ab
    p.getAccount(user).disconnectAfterAction = true;
    const later = new Date(now.getTime() + 3_600_000);
    expect(await runActions(id, later)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 1 });
    // Markieren ist idempotent: der zweite Versuch setzt dieselbe Flagge noch einmal, sonst nichts
    expect(await runActions(id, new Date(later.getTime() + 3_600_000))).toEqual({
      ausgefuehrt: 1,
      entfallen: 0,
      fehler: 0,
    });
    expect(p.getAccount(user).writes).toEqual(["flagge 1 \\Flagged", "flagge 2 \\Flagged", "flagge 1 \\Flagged"]);
    expect(await entries(id)).toMatchObject([{ status: "erledigt" }, { status: "erledigt" }]);
  });

  it("hört auf, sobald das Postfach deaktiviert ist, beim Abruf wie bei den Aktionen", async () => {
    const user = "aus@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    for (const n of [1, 2]) p.deliver(user, rawEmail(n, "aus"));
    await pollByRequest(id);
    const schalten = (wie: string) => request(`/api/quellen/${id}/${wie}`, { method: "POST" });
    await runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, async (z) => {
      const box = await p.openMailbox(z);
      const flagge = async (uid: number, f: "\\Seen" | "\\Flagged") => {
        await box.editor!.flagge(uid, f);
        await schalten("deaktivieren");
      };
      return { ...box, editor: { ...box.editor!, flagge } };
    });
    expect(p.getAccount(user).writes).toEqual(["flagge 1 \\Seen"]);
    p.deliver(user, rawEmail(3, "aus"));
    const abruf = await request(`/api/quellen/${id}/abrufen`, { method: "POST" });
    expect([abruf.status, await abruf.json()]).toEqual([
      409,
      { fehler: "Dieses Postfach ist deaktiviert. Aktiviere es zuerst." },
    ]);
    // Wieder an: weiter, wo es war
    await schalten("aktivieren");
    expect(await pollByRequest(id)).toMatchObject({ neu: 1, doppelt: 0 });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 2, entfallen: 0, fehler: 0 });
  });

  it("lässt Offenes entfallen, wenn die Aktion abgeschaltet wird", async () => {
    const user = "abgeschaltet@example.org";
    const id = await source(user);
    await configure(id, { aktion: "gelesen" });
    p.deliver(user, rawEmail(1, "ab"));
    await pollByRequest(id);
    expect((await configure(id, { aktion: "keine" })).status).toBe(200);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    expect(await readActionLog(id)).toMatchObject([{ aktion: "keine", ergebnis: "entfallen" }]);
    expect(p.getAccount(user).writes).toEqual([]);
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
