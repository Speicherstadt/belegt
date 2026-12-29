import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canWriteToMailbox } from "../../shared/mailbox-kinds.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { runMailboxActions } from "./run-actions.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

it("legt nur in Arten von Postfächern ab, in die Belegt schreiben darf", () => {
  expect(canWriteToMailbox({ art: "imap" })).toBe(true);
  expect(canWriteToMailbox({ art: "jmap" })).toBe(true);
  expect(canWriteToMailbox({ art: "gmail" })).toBe(false);
});

/* Zurücklegen in ein Postfach, aus dem Belegt alle Ordner abholt, auch „Aus dem Archiv“, und danach löscht oder verschiebt */
describe.skipIf(!testDatenbankUrl)("Mail zurücklegen bei allen Ordnern gegen Postgres", () => {
  const p = createTestMailboxes();
  const ZIEL = "Aus dem Archiv";
  const LOESCHEN = { aktion: "loeschen", loeschenBestaetigt: true };
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const request = async (path: string, body?: unknown) => {
    const res = await t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) },
      cookie,
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  async function source(benutzer: string, folders: string[], action: Record<string, unknown>) {
    for (const f of folders) p.getAccount(benutzer).folders.set(f, p.createFolder());
    const { body } = await request("/api/quellen", {
      name: benutzer,
      host: "imap.example.org",
      benutzer,
      passwort: "geheim-123",
    });
    const id = body.id as string;
    await t.abrufeAbwarten(id);
    await t.sql`update quellen set alle_ordner = true where id = ${id}`;
    expect((await request(`/api/quellen/${id}/aktion`, action)).status).toBe(200);
    return id;
  }
  async function archive(raw: Uint8Array): Promise<string> {
    const form = new FormData();
    form.set("datei", new File([new Uint8Array(raw)], "mail.eml"));
    const res = await t.anfrage("/api/mails", { method: "POST", body: form }, cookie);
    return ((await res.json()) as { neu: string[] }).neu[0]!;
  }
  const giveBack = (id: string, quelleId: string, ordner?: string) =>
    request(`/api/dokumente/${id}/zuruecklegen`, { quelleId, ordner });
  const poll = async (id: string) => (await request(`/api/quellen/${id}/abrufen`)).body;
  const later = (id: string) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, p.openMailbox, {
      now: new Date(Date.now() + 100 * 3_600_000),
    });
  const folder = (user: string, name = ZIEL) => [...(p.getAccount(user).folders.get(name)?.messages.values() ?? [])];

  beforeAll(async () => {
    t = await testApp({ openMailbox: p.openMailbox });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it.each([
    ["löscht", LOESCHEN],
    ["verschiebt", { aktion: "verschieben", ziel: "Erledigt" }],
  ])("holt „Aus dem Archiv“ mit ab, nimmt die Mail nicht neu auf und %s sie nicht", async (art, action) => {
    const user = `alle-${art}@example.org`;
    const quelle = await source(user, ["Erledigt"], action);
    const raw = rawEmail(1, art);
    const id = await archive(raw);
    expect((await giveBack(id, quelle)).status).toBe(201);
    // Auch eine andere Mail in diesem Ordner archiviert Belegt nur; im Posteingang läuft die Aktion weiter
    p.deliver(user, rawEmail(2, art), ZIEL);
    p.deliver(user, rawEmail(3, art));
    expect(await poll(quelle)).toMatchObject({ neu: 2, doppelt: 1, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(folder(user).map((m) => sha256Of(m.raw))).toEqual([sha256Of(raw), sha256Of(rawEmail(2, art))]);
    expect(folder(user, "INBOX")).toHaveLength(0);
  });

  it("behandelt nachgeholte Mails in „Aus dem Archiv“ wie neue: nicht neu aufnehmen, nicht löschen", async () => {
    const user = "alle-nachgeholt@example.org";
    const quelle = await source(user, [], LOESCHEN);
    const returned = rawEmail(1, "nachgeholt");
    const other = rawEmail(2, "nachgeholt");
    const inbox = rawEmail(3, "nachgeholt");
    expect((await giveBack(await archive(returned), quelle)).status).toBe(201);
    p.deliver(user, other, ZIEL);
    p.deliver(user, inbox);
    const { gesperrt, folders: ordner } = p.getAccount(user);
    for (const o of ordner.values()) for (const m of o.messages.values()) gesperrt.add(m.raw);
    expect(await poll(quelle)).toMatchObject({ neu: 0, doppelt: 0, refused: 3 });
    gesperrt.clear();
    expect(await poll(quelle)).toEqual({ neu: 2, doppelt: 1, anhaengeVorhanden: 0, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(folder(user)).toHaveLength(2);
    expect(folder(user, "INBOX")).toHaveLength(0);
  });

  it("lässt in „Aus dem Archiv“ auch entfallen, was dort schon vorgemerkt war", async () => {
    const user = "alle-vorgemerkt@example.org";
    const quelle = await source(user, [ZIEL], LOESCHEN);
    p.deliver(user, rawEmail(6, "vorgemerkt"));
    await poll(quelle);
    p.deliver(user, rawEmail(6, "vorgemerkt"), ZIEL);
    await t.sql`update postfach_mails set ordner = ${ZIEL} where quelle_id = ${quelle}`;
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    expect(folder(user)).toHaveLength(1);
  });

  it("erkennt „Aus dem Archiv“ unter dem Präfix des Servers, aber keinen gleichnamigen Unterordner", async () => {
    const user = "alle-praefix@example.org";
    p.getAccount(user).praefix = "Mail/";
    const own = `Mail/${ZIEL}`;
    const other = `Mail/Projekte/${ZIEL}`;
    const quelle = await source(user, [other], LOESCHEN);
    const id = await archive(rawEmail(8, "praefix"));
    expect(await giveBack(id, quelle)).toMatchObject({ status: 201, body: { ordner: own } });
    // Auch ausdrücklich gewählt; aus dem Unterordner löscht Belegt dagegen
    expect(await giveBack(id, quelle, own)).toMatchObject({ status: 200, body: { ergebnis: "vorhanden" } });
    expect((await giveBack(id, quelle, other)).status).toBe(409);
    p.deliver(user, rawEmail(9, "praefix"), own);
    p.deliver(user, rawEmail(10, "praefix"), other);
    expect(await poll(quelle)).toMatchObject({ neu: 2, doppelt: 1, fehler: null });
    // Von früher vorgemerkt, als noch keine Regel für den Ordner galt
    await t.sql`update postfach_mails set ordner = ${own} where quelle_id = ${quelle}`;
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    p.deliver(user, rawEmail(11, "praefix"), other);
    await poll(quelle);
    expect(await later(quelle)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(folder(user, own)).toHaveLength(2);
  });

  it("erkennt „Aus dem Archiv“ auch in anderer Schreibweise", async () => {
    const user = "alle-schreibweise@example.org";
    const quelle = await source(user, ["Aus dem archiv"], LOESCHEN);
    p.deliver(user, rawEmail(12, "schreibweise"), "Aus dem archiv");
    expect(await poll(quelle)).toMatchObject({ neu: 1, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(folder(user, "Aus dem archiv")).toHaveLength(1);
    const id = await archive(rawEmail(13, "schreibweise"));
    expect((await giveBack(id, quelle, "Aus dem archiv")).status).toBe(201);
  });

  it("hält wegen einer Mail ohne Betreff, Datum und Message-ID nur Mails desselben Absenders ohne Betreff fest", async () => {
    const user = "alle-leer@example.org";
    const quelle = await source(user, [], LOESCHEN);
    const bare = (from: string, text: string) => Buffer.from(`From: ${from}\r\nTo: b@example.org\r\n\r\n${text}`);
    const id = await archive(bare("a@example.org", "leer"));
    expect((await giveBack(id, quelle)).status).toBe(201);
    p.deliver(user, bare("scanner@example.org", "fremd"));
    p.deliver(user, bare("a@example.org", "leer, vom Server ergänzt"));
    expect(await poll(quelle)).toMatchObject({ neu: 2, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(folder(user, "INBOX")).toHaveLength(1);
  });

  it("rührt eine zurückgelegte Mail nicht an, die der Server ganz umschreibt, solange sie in „Aus dem Archiv“ liegt", async () => {
    const user = "alle-umgeschrieben@example.org";
    const quelle = await source(user, [], LOESCHEN);
    const id = await archive(rawEmail(7, "ganz"));
    p.getAccount(user).umschreiben = () =>
      Buffer.from("Message-ID: <neu@server>\r\nSubject: anders\r\n\r\nanderer Text");
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "abgelegt", unveraendert: null });
    expect(await poll(quelle)).toMatchObject({ neu: 1, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(folder(user)).toHaveLength(1);
  });

  it("sperrt jeden anderen Ordner, den die Quelle abholt, auch einen neuen; ausgenommene und der Zielordner sind frei", async () => {
    const user = "alle-sperre@example.org";
    const quelle = await source(user, ["Projekte", "Notizen", "Erledigt"], { aktion: "verschieben", ziel: "Erledigt" });
    await poll(quelle);
    p.getAccount(user).folders.set("Neu angelegt", p.createFolder());
    const id = await archive(rawEmail(3, "sperre"));
    for (const name of ["INBOX", "Projekte", "Neu angelegt"]) {
      const { status, body } = await giveBack(id, quelle, name);
      expect(status, name).toBe(409);
      expect(body.fehler).toContain(name);
      expect(body.fehler).toContain(ZIEL);
    }
    expect((await giveBack(id, quelle, "Notizen")).status).toBe(201);
    expect((await giveBack(id, quelle, "Erledigt")).status).toBe(201);
    expect((await giveBack(id, quelle)).status).toBe(201);
  });

  it("rührt eine umgeschriebene Mail nicht an, wenn Belegt vor dem Protokoll abstürzt", async () => {
    const user = "alle-absturz@example.org";
    const quelle = await source(user, [ZIEL], LOESCHEN);
    const raw = rawEmail(4, "absturz");
    const rewritten = Buffer.concat([Buffer.from("X-Server: umgeschrieben\r\n"), raw]);
    const id = await archive(raw);
    p.deliver(user, rewritten, ZIEL);
    await t.sql`insert into zurueckgelegte_mails (dokument_id, host, benutzer, ordner, sha256, ergebnis)
                values (${id}, 'imap.example.org', ${user}, ${ZIEL}, ${sha256Of(raw)}, 'laeuft')`;
    // Ob es dieselbe ist, steht nicht fest: Belegt archiviert sie lieber noch einmal, als sie auszulassen
    p.deliver(user, rawEmail(5, "absturz"));
    expect(await poll(quelle)).toMatchObject({ neu: 2, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(folder(user)).toHaveLength(1);
    expect(folder(user, "INBOX")).toHaveLength(0);
  });
});
