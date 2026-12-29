import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { runMailboxActions } from "./run-actions.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

/*
 * Löschen im Postfach nach dem Abholen: nur ausdrücklich bestätigt, erst nach der Wartezeit, auf Wunsch erst mit Sperre
 * im Bucket, und nur, was Byte für Byte dem Original im Archiv gleicht. Dazu, wer Aktionen einstellen darf.
 */
describe.skipIf(!testDatenbankUrl)("Löschen im Postfach über IMAP", () => {
  const p = createTestMailboxes();
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const HOUR_MS = 3_600_000;
  const request = (path: string, init: RequestInit = {}, asCookie = cookie) => t.anfrage(path, init, asCookie);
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
  const configure = (id: string, action: Record<string, unknown>, asCookie = cookie) =>
    request(`/api/quellen/${id}/aktion`, json(action), asCookie);
  const pollMailbox = async (id: string) => (await request(`/api/quellen/${id}/abrufen`, { method: "POST" })).json();
  const runActions = (id: string, now: Date) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, p.openMailbox, { now });

  beforeAll(async () => {
    t = await testApp({ openMailbox: p.openMailbox, objectLock: true });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("lehnt Löschen ohne ausdrückliche Bestätigung ab, auch in der Datenbank", async () => {
    const id = await source("ohne@example.org");
    const res = await configure(id, { aktion: "loeschen" });
    expect(res.status).toBe(400);
    expect((await res.json()).fehler).toContain("bestätigt");
    expect((await configure(id, { aktion: "loeschen", loeschenBestaetigt: false })).status).toBe(400);
    await expect(t.sql`update quellen set aktion = 'loeschen' where id = ${id}`).rejects.toThrow(
      /quellen_loeschen_bestaetigt/,
    );
    const [q] = await t.sql`select aktion from quellen where id = ${id}`;
    expect(q!.aktion).toBe("keine");
  });

  it.each([
    ["die Aktion abgeschaltet", { aktion: "keine" }],
    ["die Wartezeit verlängert", { aktion: "loeschen", warteStunden: 48, loeschenBestaetigt: true }],
  ])("hört sofort auf zu löschen, wenn jemand währenddessen %s hat", async (_, change) => {
    const user = `schalter-${change.aktion}@example.org`;
    const id = await source(user);
    await configure(id, { aktion: "loeschen", warteStunden: 1, loeschenBestaetigt: true });
    for (const n of [1, 2, 3]) p.deliver(user, rawEmail(n, user));
    await pollMailbox(id);
    const later = new Date(Date.now() + 2 * HOUR_MS);
    // Geändert, während Belegt die zweite Mail zum Vergleich holt
    const openMailbox: typeof p.openMailbox = async (access) => {
      const mailbox = await p.openMailbox(access);
      const raw = async (uid: number) => {
        if (uid === 2) expect((await configure(id, change)).status).toBe(200);
        return mailbox.editor!.roh(uid);
      };
      return { ...mailbox, editor: { ...mailbox.editor!, roh: raw } };
    };
    const result = await runMailboxActions(t, t.schluessel, id, openMailbox, { now: later });
    expect(result).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(p.getAccount(user).writes).toEqual(["loeschen 1"]);
    // Der nächste Lauf richtet sich nach der neuen Einstellung
    expect(await runActions(id, later)).toEqual({
      ausgefuehrt: 0,
      entfallen: change.aktion === "keine" ? 2 : 0,
      fehler: 0,
    });
    expect(p.getAccount(user).writes).toEqual(["loeschen 1"]);
  });

  it("löscht erst nach der Wartezeit und hält fest, wer bestätigt hat", async () => {
    const user = "loeschen@example.org";
    const id = await source(user);
    const res = await configure(id, { aktion: "loeschen", warteStunden: 24, loeschenBestaetigt: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      aktion: "loeschen",
      loeschenWarteStunden: 24,
      loeschenBestaetigtVon: "nutzer:anna@example.org",
    });
    const [audit] = await t.sql`select actor, new_value from audit_log where table_name = 'quellen'
                                 order by seq desc limit 1`;
    expect(audit).toMatchObject({ actor: "nutzer:anna@example.org", new_value: { aktion: "loeschen" } });
    p.deliver(user, rawEmail(1, "loeschen"));
    await pollMailbox(id);
    const now = new Date();
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(await runActions(id, new Date(now.getTime() + 23 * HOUR_MS))).toEqual({
      ausgefuehrt: 0,
      entfallen: 0,
      fehler: 0,
    });
    expect(p.getAccount(user).folders.get("INBOX")!.messages.size).toBe(1);
    expect(await runActions(id, new Date(now.getTime() + 25 * HOUR_MS))).toEqual({
      ausgefuehrt: 1,
      entfallen: 0,
      fehler: 0,
    });
    expect(p.getAccount(user).writes).toEqual(["loeschen 1"]);
    expect(p.getAccount(user).folders.get("INBOX")!.messages.size).toBe(0);
    // Im Archiv bleibt die Mail
    const [archived] =
      await t.sql`select count(*)::int as n from mails m join postfach_mails pm on pm.dokument_id = m.dokument_id
                             where pm.quelle_id = ${id}`;
    expect(archived!.n).toBe(1);
    const { eintraege: entries, stand: status } = await (await request(`/api/quellen/${id}/aktionen`)).json();
    expect(status).toMatchObject({ erledigt: 1, offen: 0 });
    expect(entries).toMatchObject([{ aktion: "loeschen", ergebnis: "ausgefuehrt", uid: 1 }]);
    // Ein zweiter Lauf tut nichts mehr
    expect(await runActions(id, new Date(now.getTime() + 48 * HOUR_MS))).toEqual({
      ausgefuehrt: 0,
      entfallen: 0,
      fehler: 0,
    });
  });

  it("löscht nicht, wenn die Mail im Postfach vom Original abweicht", async () => {
    const user = "abweichung@example.org";
    const id = await source(user);
    await configure(id, { aktion: "loeschen", warteStunden: 1, loeschenBestaetigt: true });
    const uid = p.deliver(user, rawEmail(1, "abweichung"));
    await pollMailbox(id);
    p.getAccount(user).folders.get("INBOX")!.messages.get(uid)!.raw = rawEmail(2, "abweichung");
    expect(await runActions(id, new Date(Date.now() + 2 * HOUR_MS))).toEqual({
      ausgefuehrt: 0,
      entfallen: 0,
      fehler: 1,
    });
    const [e] = await t.sql`select status from postfach_mails where quelle_id = ${id}`;
    expect(e!.status).toBe("fehlgeschlagen");
    expect(p.getAccount(user).writes).toEqual([]);
  });

  it("löscht nicht, wenn die Mail im Archiv gelöscht ist, auch wenn die Datei noch im Speicher liegt", async () => {
    const user = "archivgeloescht@example.org";
    const id = await source(user);
    await configure(id, { aktion: "loeschen", warteStunden: 1, loeschenBestaetigt: true });
    const raw = rawEmail(1, "archivgeloescht");
    p.deliver(user, raw);
    await pollMailbox(id);
    const [e] = await t.sql`select dokument_id from postfach_mails where quelle_id = ${id}`;
    await request(`/api/dokumente/${e!.dokument_id}/einordnung`, json({ art: "frei", entstanden: "2026-01-02" }));
    expect((await request(`/api/dokumente/${e!.dokument_id}/loeschung`, { method: "POST" })).status).toBe(201);
    // Das Entfernen der Datei läuft nach der Löschung und kann scheitern (offene Entfernung, S3 noch gesperrt)
    await t.speicher.speichern(raw);
    expect(await runActions(id, new Date(Date.now() + 2 * HOUR_MS))).toMatchObject({ ausgefuehrt: 0 });
    expect(p.getAccount(user).writes).toEqual([]);
    expect(p.getAccount(user).folders.get("INBOX")!.messages.size).toBe(1);
  });

  it("löscht mit „erst nach Sperre“ erst, wenn die Datei im Bucket gesperrt ist", async () => {
    const user = "sperre@example.org";
    const id = await source(user);
    await configure(id, { aktion: "loeschen", warteStunden: 1, nachSperre: true, loeschenBestaetigt: true });
    p.deliver(user, rawEmail(1, "sperre"));
    await pollMailbox(id);
    const later = new Date(Date.now() + 2 * HOUR_MS);
    expect(await runActions(id, later)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    const [e] = await t.sql`select sha256 from postfach_mails where quelle_id = ${id}`;
    await t.sql`insert into objektsperren (sha256, bis) values (${e!.sha256}, current_date + 3650)`;
    expect(await runActions(id, later)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(p.getAccount(user).writes).toEqual(["loeschen 1"]);
    expect((await (await request(`/api/quellen/${id}/aktionen`)).json()).objektsperre).toBe(true);
  });

  it("behandelt Verschieben in den Papierkorb wie Löschen: Bestätigung, Wartezeit, gleicher Inhalt", async () => {
    const user = "papierkorb@example.org";
    const id = await source(user);
    p.getAccount(user).folders.set("Papierkorb", p.createFolder());
    const unconfirmed = await configure(id, { aktion: "verschieben", ziel: "Papierkorb" });
    expect(unconfirmed.status).toBe(400);
    expect((await unconfirmed.json()).fehler).toContain("bestätigt");
    const res = await configure(id, {
      aktion: "verschieben",
      ziel: "Papierkorb",
      warteStunden: 24,
      loeschenBestaetigt: true,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ loeschenBestaetigtVon: "nutzer:anna@example.org" });
    p.deliver(user, rawEmail(1, "papierkorb"));
    const modified = p.deliver(user, rawEmail(2, "papierkorb"));
    await pollMailbox(id);
    p.getAccount(user).folders.get("INBOX")!.messages.get(modified)!.raw = rawEmail(3, "papierkorb");
    const now = new Date();
    expect(await runActions(id, now)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.getAccount(user).writes).toEqual([]);
    expect(await runActions(id, new Date(now.getTime() + 25 * HOUR_MS))).toEqual({
      ausgefuehrt: 1,
      entfallen: 0,
      fehler: 1,
    });
    expect(p.getAccount(user).writes).toEqual(["verschieben 1 Papierkorb"]);
    // Auch an der Datenbank vorbei nicht ohne Bestätigung
    await expect(
      t.sql`update quellen set loeschen_bestaetigt_von = null, loeschen_bestaetigt_am = null where id = ${id}`,
    ).rejects.toThrow(/quellen_papierkorb_bestaetigt/);
  });

  it("verschiebt nicht in einen Papierkorb, der ohne Bestätigung als Ziel eingetragen ist", async () => {
    const user = "papierkorb-sql@example.org";
    const id = await source(user);
    p.getAccount(user).folders.set("Trash", p.createFolder());
    await t.sql`update quellen set aktion = 'verschieben', aktion_ziel = 'Trash', aktion_ziel_pfad = 'Trash'
                 where id = ${id}`;
    p.deliver(user, rawEmail(1, "papierkorb-sql"));
    await pollMailbox(id);
    expect(await runActions(id, new Date(Date.now() + 25 * HOUR_MS))).toMatchObject({ ausgefuehrt: 0, fehler: 1 });
    expect(p.getAccount(user).writes).toEqual([]);
  });

  it("nimmt die Bestätigung mit einer anderen Aktion zurück", async () => {
    const id = await source("zurueck@example.org");
    await configure(id, { aktion: "loeschen", loeschenBestaetigt: true });
    expect(await (await configure(id, { aktion: "gelesen" })).json()).toMatchObject({
      aktion: "gelesen",
      loeschenBestaetigtVon: null,
      loeschenBestaetigtAm: null,
    });
  });

  it("nennt in der Verfahrensdokumentation je Postfach die Aktion, beim Löschen Wartezeit und Bestätigung", async () => {
    const documentation = JSON.stringify(await (await request("/api/verfahrensdoku")).json());
    expect(documentation).toContain(
      "Postfach „loeschen@example.org“: loeschen@example.org auf imap.example.org, Ordner INBOX; nach dem Abholen: löschen, frühestens 24 Stunden nach der Archivierung; ausdrücklich bestätigt von nutzer:anna@example.org am",
    );
    expect(documentation).toContain(
      "nach dem Abholen: löschen, frühestens 1 Stunde nach der Archivierung und erst mit Sperre",
    );
    expect(documentation).toContain(
      "Postfach „ohne@example.org“: ohne@example.org auf imap.example.org, Ordner INBOX; nach dem Abholen: keine Aktion, nur lesend",
    );
    expect(documentation).toContain(
      "Löschen im Postfach, auch Verschieben in einen Papierkorb, muss der Inhaber ausdrücklich bestätigen",
    );
    expect(documentation).toContain(
      "nach dem Abholen: in den Papierkorb „Papierkorb“ verschieben, wie Löschen frühestens 24 Stunden nach der Archivierung; ausdrücklich bestätigt von nutzer:anna@example.org am",
    );
  });

  it("lässt nur den Inhaber mit Sitzung Aktionen einstellen und Ordner sehen", async () => {
    const id = await source("rechte@example.org");
    const taxAdvisor = await zugangAnlegen(t, cookie, "stb@example.org", { rolle: "steuerberatung" });
    const token = await tokenAnlegen(t, cookie, "schreiben");
    expect((await configure(id, { aktion: "gelesen" }, taxAdvisor)).status).toBe(403);
    expect((await request(`/api/quellen/${id}/ordner`, {}, taxAdvisor)).status).toBe(403);
    const withToken = await t.app.request(`http://localhost:3000/api/quellen/${id}/aktion`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ aktion: "loeschen", loeschenBestaetigt: true }),
    });
    expect(withToken.status).toBe(403);
    const [q] = await t.sql`select aktion from quellen where id = ${id}`;
    expect(q!.aktion).toBe("keine");
    // Lesen darf die Steuerberatung das Protokoll
    expect((await request(`/api/quellen/${id}/aktionen`, {}, taxAdvisor)).status).toBe(200);
  });
});
