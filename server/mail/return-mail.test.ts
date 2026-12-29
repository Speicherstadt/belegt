import { rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import { runMailboxActions } from "./run-actions.ts";
import { smtpServer } from "./smtp.ts";
import { testJmapStore } from "./test-jmap-store.ts";
import { containedMail, journalReport, reportLines } from "./test-journal-report.ts";
import { createTestMailboxes, rawEmail } from "./test-mailboxes.ts";

/* Archivierte Mail in ein Postfach zurücklegen: unverändert, einmal, und danach vor den Aktionen des Abrufs sicher */
describe.skipIf(!testDatenbankUrl)("Mail zurücklegen gegen Postgres", () => {
  const p = createTestMailboxes();
  const j = testJmapStore();
  const ZIEL = "Aus dem Archiv";
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const request = (path: string, init: RequestInit = {}, as = cookie) => t.anfrage(path, init, as);
  const json = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  async function source(benutzer: string, more: Record<string, unknown> = {}) {
    const res = await request(
      "/api/quellen",
      json({ name: benutzer, host: "imap.example.org", benutzer, passwort: "geheim-123", ...more }),
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await t.abrufeAbwarten(id);
    return id;
  }
  async function archive(raw: Uint8Array): Promise<string> {
    const form = new FormData();
    form.set("datei", new File([new Uint8Array(raw)], "mail.eml"));
    const res = await request("/api/mails", { method: "POST", body: form });
    const { neu, doppelt } = (await res.json()) as { neu: string[]; doppelt: string[] };
    return [...neu, ...doppelt][0]!;
  }
  const giveBack = async (id: string, quelleId: string, ordner?: string | null, as = cookie) => {
    const res = await request(`/api/dokumente/${id}/zuruecklegen`, json({ quelleId, ordner }), as);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const poll = async (id: string) => (await request(`/api/quellen/${id}/abrufen`, { method: "POST" })).json();
  const configure = (id: string, action: Record<string, unknown>) => request(`/api/quellen/${id}/aktion`, json(action));
  const later = (id: string) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, p.openMailbox, {
      now: new Date(Date.now() + 100 * 3_600_000),
      fetchRequest: j.abfragen,
    });
  const folder = (user: string, name = ZIEL) => [...(p.getAccount(user).folders.get(name)?.messages.values() ?? [])];
  const documents = async () => (await t.sql`select count(*)::int as n from dokumente`)[0]!.n as number;
  const rows = (id: string) =>
    t.sql`select ergebnis, benutzer, ordner, meldung, sha256, sha256_postfach, beendet_am from zurueckgelegte_mails
           where dokument_id = ${id} order by begonnen_am`;

  beforeAll(async () => {
    t = await testApp({ openMailbox: p.openMailbox, fetchRequest: j.abfragen });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("legt das Original unverändert in den Ordner „Aus dem Archiv“, ein zweiter Klick nichts mehr", async () => {
    const user = "a@example.org";
    const quelle = await source(user);
    const raw = rawEmail(1, "zurueck");
    const id = await archive(raw);
    expect(await giveBack(id, quelle)).toEqual({
      status: 201,
      body: { ergebnis: "abgelegt", postfach: user, ordner: ZIEL, unveraendert: true },
    });
    expect(folder(user).map((m) => sha256Of(m.raw))).toEqual([sha256Of(raw)]);
    expect([...folder(user)[0]!.flags]).toEqual(["\\Seen"]);
    expect(await giveBack(id, quelle)).toMatchObject({ status: 200, body: { ergebnis: "vorhanden", ordner: ZIEL } });
    expect(folder(user)).toHaveLength(1);
    // In einen anderen Ordner geht sie noch einmal
    expect((await giveBack(id, quelle, "INBOX")).status).toBe(201);
    expect((await giveBack(id, quelle, "Gibt es nicht")).status).toBe(400);
  });

  it("nennt im Protokoll Person, Mail, Postfach und Ordner; Beendetes lässt sich nicht ändern", async () => {
    const user = "protokoll@example.org";
    const id = await archive(rawEmail(2, "zurueck"));
    await giveBack(id, await source(user));
    const audit = await t.sql`select actor, action, new_value from audit_log
                               where table_name = 'zurueckgelegte_mails' and new_value ->> 'dokument_id' = ${id} order by seq`;
    expect(audit.map((a) => [a.actor, a.action, a.new_value.ergebnis])).toEqual([
      ["nutzer:anna@example.org", "INSERT", "laeuft"],
      ["nutzer:anna@example.org", "UPDATE", "abgelegt"],
    ]);
    expect(audit[1]!.new_value).toMatchObject({ benutzer: user, ordner: ZIEL });
    await expect(t.sql`update zurueckgelegte_mails set ordner = 'x' where dokument_id = ${id}`).rejects.toThrow();
    await expect(t.sql`delete from zurueckgelegte_mails where dokument_id = ${id}`).rejects.toThrow();

    const history = async (as: string) =>
      (
        (await (await request(`/api/dokumente/${id}/verlauf`, {}, as)).json()) as {
          ereignisse: { tabelle: string; akteur: string; detail: string | null }[];
        }
      ).ereignisse.filter((e) => e.tabelle === "zurueckgelegte_mails");
    expect(await history(cookie)).toMatchObject([{ akteur: "nutzer:anna@example.org", detail: `${user}, ${ZIEL}` }]);
    // In wessen Postfach sie ging, geht Mitarbeiter nichts an: Es kann das einer Blindkopie sein
    const employee = await zugangAnlegen(t, cookie, "max@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: { ohneOrdnung: true },
    });
    expect(await history(employee)).toMatchObject([{ detail: null }]);
  });

  it("darf nur der Inhaber mit Sitzung", async () => {
    const quelle = await source("rechte@example.org");
    const id = await archive(rawEmail(3, "zurueck"));
    const berater = await zugangAnlegen(t, cookie, "steuer@example.org", { rolle: "steuerberatung" });
    expect((await giveBack(id, quelle, null, berater)).status).toBe(403);
    const token = await tokenAnlegen(t, cookie, "schreiben");
    const init = json({ quelleId: quelle });
    const res = await t.anfrage(`/api/dokumente/${id}/zuruecklegen`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
    expect(folder("rechte@example.org")).toEqual([]);
  });

  it("sperrt Papierkorb und den Ordner, aus dem eine Aktion löscht oder verschiebt, über alle Quellen des Postfachs", async () => {
    const user = "sperre@example.org";
    p.getAccount(user).folders.set("Papierkorb", p.createFolder());
    const quelle = await source(user);
    const zweite = await source(user, { name: "Sperre, Ablage", ordner: "INBOX" });
    await configure(zweite, { aktion: "loeschen", loeschenBestaetigt: true });
    const id = await archive(rawEmail(4, "zurueck"));
    const locked = await giveBack(id, quelle, "INBOX");
    expect(locked.status).toBe(409);
    expect(locked.body.fehler).toContain("INBOX");
    expect((await giveBack(id, quelle, "Papierkorb")).status).toBe(400);
    expect(await rows(id)).toEqual([]);
    await configure(zweite, { aktion: "gelesen" });
    expect((await giveBack(id, quelle, "INBOX")).status).toBe(201);
  });

  it("nimmt eine zurückgelegte Mail beim Abruf nicht neu auf und rührt sie nicht an, auch bei später eingestellter Aktion", async () => {
    const user = "spaeter@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(5, "zurueck"));
    await giveBack(id, quelle, "INBOX");
    await configure(quelle, { aktion: "loeschen", loeschenBestaetigt: true });
    const before = await documents();
    expect(await poll(quelle)).toMatchObject({ neu: 0, doppelt: 1, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    // Auch nach neuer Nummerierung des Ordners
    p.renumber(user);
    expect(await poll(quelle)).toMatchObject({ neu: 0, doppelt: 1 });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(folder(user, "INBOX")).toHaveLength(1);
    expect(await documents()).toBe(before);
  });

  it("lässt eine schon vorgemerkte Aktion an der Mail entfallen", async () => {
    const user = "vorgemerkt@example.org";
    const quelle = await source(user);
    await configure(quelle, { aktion: "loeschen", loeschenBestaetigt: true });
    p.deliver(user, rawEmail(6, "zurueck"));
    await poll(quelle);
    await giveBack(await archive(rawEmail(6, "zurueck")), quelle);
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 0 });
    expect(folder(user, "INBOX")).toHaveLength(1);
    expect(folder(user)).toHaveLength(1);
  });

  it("erkennt eine vom Mailserver umgeschriebene Mail: kein zweites Dokument, kein zweites Ablegen", async () => {
    const user = "exchange@example.org";
    const quelle = await source(user);
    p.getAccount(user).umschreiben = (raw) => Buffer.concat([Buffer.from("X-Server: umgeschrieben\r\n"), raw]);
    const withDate = Buffer.concat([Buffer.from("Date: Tue, 03 Nov 2026 08:12:04 +0100\r\n"), rawEmail(7, "zurueck")]);
    const id = await archive(withDate);
    expect(await giveBack(id, quelle)).toMatchObject({
      status: 201,
      body: { ergebnis: "abgelegt", unveraendert: false },
    });
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "vorhanden" });
    const rest = await source(user, { name: "Exchange, Archivordner", ordner: ZIEL });
    const [row] = await rows(id);
    expect(row!.sha256_postfach).not.toBe(row!.sha256);
    expect(folder(user)).toHaveLength(1);
    const [q] = await t.sql`select letzte_uid from quellen where id = ${rest}`;
    expect(Number(q!.letzte_uid)).toBe(1);
    const copies = await t.sql`select dokument_id from mails where betreff = 'zurueck 7'`;
    expect(copies.map((c) => c.dokument_id)).toEqual([id]);
  });

  it("legt nach einem Abbruch zwischen Ablegen und Protokoll nichts doppelt ab", async () => {
    const user = "abbruch@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(8, "zurueck"));
    p.getAccount(user).disconnectAfterAction = true;
    expect((await giveBack(id, quelle)).status).toBe(502);
    expect(folder(user)).toHaveLength(1);
    expect(await giveBack(id, quelle)).toMatchObject({ status: 200, body: { ergebnis: "vorhanden" } });
    expect(folder(user)).toHaveLength(1);
    // Das Protokoll sagt, dass Belegt sie beim ersten Versuch abgelegt hat
    expect((await rows(id)).map((r) => r.ergebnis)).toEqual(["fehler", "abgelegt"]);

    // Belegt selbst stürzt dazwischen ab: Vorgang und Sperre bleiben offen, erst nach der Frist geht es weiter
    const second = await archive(rawEmail(9, "zurueck"));
    p.getAccount(user)
      .folders.get(ZIEL)!
      .messages.set(99, { raw: rawEmail(9, "zurueck"), flags: new Set() });
    await t.sql`insert into zurueckgelegte_mails (dokument_id, host, benutzer, ordner, sha256, ergebnis)
                values (${second}, 'imap.example.org', ${user}, ${ZIEL}, ${sha256Of(rawEmail(9, "zurueck"))}, 'laeuft')`;
    await t.sql`insert into zuruecklegen_sperren (dokument_id, inhaber) values (${second}, gen_random_uuid())`;
    expect((await giveBack(second, quelle)).status).toBe(409);
    await t.sql`update zuruecklegen_sperren set seit = now() - interval '6 minutes' where dokument_id = ${second}`;
    expect(await giveBack(second, quelle)).toMatchObject({ status: 200, body: { ergebnis: "vorhanden" } });
    expect((await rows(second)).map((r) => r.ergebnis)).toEqual(["fehler", "abgelegt"]);
  });

  it("legt bei zwei Klicks zugleich nur eine ab", async () => {
    const user = "zugleich@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(10, "zurueck"));
    const both = await Promise.all([giveBack(id, quelle), giveBack(id, quelle)]);
    expect(both.filter((r) => r.status === 201)).toHaveLength(1);
    expect(folder(user)).toHaveLength(1);
  });

  it("findet eine Mail ohne Message-ID an ihren Rohdaten wieder", async () => {
    const user = "ohne-id@example.org";
    const quelle = await source(user);
    const id = await archive(Buffer.from("From: a@example.org\r\nSubject: ohne\r\n\r\nText"));
    await giveBack(id, quelle);
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "vorhanden" });
    expect(folder(user)).toHaveLength(1);
  });

  it("hält eine andere Mail mit derselben Message-ID nicht für die gesuchte", async () => {
    const user = "liste@example.org";
    const quelle = await source(user);
    const raw = Buffer.from(rawEmail(11, "zurueck")).toString();
    p.getAccount(user).folders.set(ZIEL, p.createFolder());
    p.deliver(user, Buffer.from(raw.replace("Subject: ", "Subject: [Liste] ")), ZIEL);
    expect((await giveBack(await archive(Buffer.from(raw)), quelle)).status).toBe(201);
    expect(folder(user)).toHaveLength(2);
  });

  it("legt nichts ab, wenn das Original fehlt, verändert oder gelöscht ist", async () => {
    const user = "original@example.org";
    const quelle = await source(user);
    const damaged = rawEmail(12, "zurueck");
    const id = await archive(damaged);
    const path = t.speicher.pfad(sha256Of(damaged));
    await rm(path, { force: true });
    await writeFile(path, "verändert");
    const changed = await giveBack(id, quelle);
    expect(changed).toMatchObject({ status: 409, body: { fehler: expect.stringContaining("verändert") } });
    await rm(path, { force: true });
    expect(await giveBack(id, quelle)).toMatchObject({
      status: 409,
      body: { fehler: expect.stringContaining("fehlt") },
    });

    const deleted = await archive(rawEmail(13, "zurueck"));
    await request(`/api/dokumente/${deleted}/einordnung`, json({ art: "frei", entstanden: "2026-01-01" }));
    expect((await request(`/api/dokumente/${deleted}/loeschung`, { method: "POST" })).status).toBe(201);
    expect((await giveBack(deleted, quelle)).status).toBe(410);
    expect(p.getAccount(user).folders.has(ZIEL)).toBe(false);
    expect((await giveBack(crypto.randomUUID(), quelle)).status).toBe(404);
  });

  it("nennt den Grund, wenn der Mailserver ablehnt oder das Postfach deaktiviert ist", async () => {
    const user = "recht@example.org";
    const quelle = await source(user);
    const id = await archive(rawEmail(14, "zurueck"));
    p.getAccount(user).ablegenFehler = Object.assign(new Error("Command failed"), {
      serverResponseCode: "NOPERM",
      responseText: "Permission denied",
    });
    expect(await giveBack(id, quelle)).toMatchObject({
      status: 502,
      body: { fehler: expect.stringContaining("fehlt das Recht") },
    });
    expect((await rows(id))[0]).toMatchObject({
      ergebnis: "fehler",
      meldung: expect.stringContaining("fehlt das Recht"),
    });
    p.getAccount(user).ablegenFehler = Object.assign(new Error("Command failed"), { serverResponseCode: "OVERQUOTA" });
    expect((await giveBack(id, quelle)).body.fehler).toContain("voll");
    await request(`/api/quellen/${quelle}/deaktivieren`, { method: "POST" });
    expect((await giveBack(id, quelle)).status).toBe(409);
  });

  it("legt aus einem Journalbericht nur die enthaltene Mail zurück und nimmt sie nicht neu auf", async () => {
    const user = "journal@example.org";
    const quelle = await source(user);
    const token = await tokenAnlegen(t, cookie, "schreiben");
    const server = smtpServer(t, { exchangeReports: true });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const send = async (raw: Buffer) => {
      const { response } = await nodemailer
        .createTransport({
          host: "127.0.0.1",
          port: (server.server.address() as AddressInfo).port,
          ignoreTLS: true,
          auth: { user: "exchange", pass: token },
        })
        .sendMail({ envelope: { from: "e@example.org", to: ["journal@belegt.example"] }, raw });
      return response.split(" ").pop()!;
    };
    const subject = "Bericht zurueck";
    const id = await send(journalReport(subject, reportLines(subject), [containedMail(subject)]));
    const unreadable = await send(journalReport("kaputt", ["Subject: kaputt"], [containedMail("kaputt")]));
    await new Promise<void>((ok) => server.close(() => ok()));

    expect((await giveBack(id, quelle, "INBOX")).status).toBe(201);
    expect(Buffer.from(folder(user, "INBOX")[0]!.raw).equals(containedMail(subject))).toBe(true);
    expect(Buffer.from(folder(user, "INBOX")[0]!.raw).toString()).not.toContain("geheim-bcc");
    const before = await documents();
    expect(await poll(quelle)).toMatchObject({ neu: 0, doppelt: 1 });
    expect(await documents()).toBe(before);

    expect(await giveBack(unreadable, quelle)).toMatchObject({
      status: 409,
      body: { fehler: expect.stringContaining("Journalbericht") },
    });
  });

  it("legt über JMAP ab: Ordner anlegen, unverändert, einmal, und beim Abruf nicht neu", async () => {
    const raw = rawEmail(15, "zurueck");
    const id = await archive(raw);
    const quelle = await source("jmap@example.org", { art: "jmap", host: "jmap.example.org" });
    expect(await giveBack(id, quelle)).toMatchObject({
      status: 201,
      body: { ergebnis: "abgelegt", ordner: ZIEL, unveraendert: true },
    });
    const [mail] = [...j.state.mails.values()];
    expect(mail).toMatchObject({ mailboxIds: { neu: true }, keywords: { $seen: true } });
    expect(Buffer.from(j.state.blobs.get(mail!.blobId)!).equals(raw)).toBe(true);
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "vorhanden" });
    expect(j.state.mails.size).toBe(1);
    expect((await giveBack(id, quelle, "ablage")).status).toBe(400);

    // Der abgeholte Ordner, hier über seine Rolle eingetragen, ist mit einer verschiebenden Aktion gesperrt
    await configure(quelle, { aktion: "verschieben", ziel: "projekte" });
    expect((await giveBack(id, quelle, "ein")).status).toBe(409);
    await configure(quelle, { aktion: "keine" });
    expect((await giveBack(id, quelle, "ein")).status).toBe(201);
    await configure(quelle, { aktion: "verschieben", ziel: "projekte" });
    const before = await documents();
    expect(await poll(quelle)).toMatchObject({ neu: 0, doppelt: 1, fehler: null });
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(await documents()).toBe(before);
  });

  it("nimmt über JMAP eine Mail, die der Server schon kennt, zusätzlich in den Ordner", async () => {
    const quelle = await source("jmap2@example.org", { art: "jmap", host: "jmap.example.org" });
    const raw = rawEmail(16, "zurueck");
    const known = j.add(raw, "projekte");
    j.state.unique = true;
    const id = await archive(raw);
    expect(await giveBack(id, quelle, "ein")).toMatchObject({ status: 200, body: { ergebnis: "vorhanden" } });
    expect(j.state.mails.get(known)!.mailboxIds).toEqual({ projekte: true, ein: true });
    j.state.reject = "forbidden";
    expect((await giveBack(await archive(rawEmail(17, "zurueck")), quelle)).body.fehler).toContain("fehlt das Recht");
  });
});
