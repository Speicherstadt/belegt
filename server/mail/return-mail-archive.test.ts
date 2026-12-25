import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen, zugangAnlegen } from "../test-zugaenge.ts";
import type { Oeffnen } from "./abruf.ts";
import { runMailboxActions } from "./run-actions.ts";
import { testJmapStore } from "./test-jmap-store.ts";
import { mailRoh, testPostfaecher } from "./test-postfach.ts";

/*
 * Zurücklegen darf nie dazu führen, dass der Abruf eine andere Mail auslässt: Im Zweifel archiviert er doppelt und lässt nur
 * die Aktion weg. Dazu, was Dritte vom Zielpostfach und von Blindkopien erfahren
 */
describe.skipIf(!testDatenbankUrl)("Zurücklegen: Archivieren fällt nie aus, gegen Postgres", () => {
  const p = testPostfaecher();
  const j = testJmapStore();
  const ZIEL = "Aus dem Archiv";
  /** Greift in das Ablegen ein: davor, danach (mit eigener UID), vor dem Zurücklesen */
  const hook: {
    before?: () => Promise<void>;
    after?: () => number | null;
    load?: () => Promise<void>;
  } = {};
  const oeffnen: Oeffnen = async (access) => {
    const mailbox = await p.oeffnen(access);
    const { ablage } = mailbox;
    if (!ablage) return mailbox;
    const append: typeof ablage.append = async (raw, date) => {
      await hook.before?.();
      const uid = await ablage.append(raw, date);
      return hook.after ? hook.after() : uid;
    };
    const load: typeof ablage.load = async (uid) => {
      await hook.load?.();
      return ablage.load(uid);
    };
    return { ...mailbox, ablage: { ...ablage, append, load } };
  };
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const post = async (path: string, body: unknown = {}) => {
    const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    const res = await t.anfrage(path, init, cookie);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  async function source(benutzer: string, more: Record<string, unknown> = {}) {
    const input = { name: benutzer, host: "imap.example.org", benutzer, passwort: "geheim-123", ...more };
    const { status, body } = await post("/api/quellen", input);
    expect(status).toBe(201);
    await t.abrufeAbwarten(body.id as string);
    return body.id as string;
  }
  async function archive(raw: Uint8Array): Promise<string> {
    const form = new FormData();
    form.set("datei", new File([new Uint8Array(raw)], "mail.eml"));
    const res = await t.anfrage("/api/mails", { method: "POST", body: form }, cookie);
    return ((await res.json()) as { neu: string[] }).neu[0]!;
  }
  const giveBack = (id: string, quelleId: string, ordner?: string, more: object = {}) =>
    post(`/api/dokumente/${id}/zuruecklegen`, { quelleId, ordner, ...more });
  const poll = async (id: string) => (await post(`/api/quellen/${id}/abrufen`)).body;
  const deleteAfterFetch = (id: string) =>
    post(`/api/quellen/${id}/aktion`, { aktion: "loeschen", loeschenBestaetigt: true });
  const later = (id: string) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, p.oeffnen, {
      now: new Date(Date.now() + 100 * 3_600_000),
    });
  /** So viele Mails im Archiv enthalten diesen Text */
  const archived = async (needle: string) =>
    (await t.sql`select count(*)::int as n from mails where text like ${`%${needle}%`}`)[0]!.n as number;
  const withText = (raw: Uint8Array, text: string) => Buffer.concat([raw, Buffer.from(` ${text}`)]);
  const rewrite = (raw: Uint8Array) => Buffer.concat([Buffer.from("X-Server: umgeschrieben\r\n"), raw]);
  const rows = (id: string) =>
    t.sql`select ergebnis, sha256_postfach, uid, jmap_id, blindkopien_bestaetigt from zurueckgelegte_mails
           where dokument_id = ${id} order by begonnen_am`;

  beforeAll(async () => {
    t = await testApp({ oeffnen, abfragen: j.abfragen });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterEach(() => {
    for (const k of Object.keys(hook) as (keyof typeof hook)[]) delete hook[k];
    j.state.unique = false;
  });
  afterAll(() => t?.aufraeumen());

  it("archiviert eine fremde Mail, deren UID der Server für die eigene hält", async () => {
    const user = "fremde-uid@example.org";
    const quelle = await source(user);
    const id = await archive(mailRoh(1, "uid"));
    hook.after = () => p.einliefern(user, withText(mailRoh(2, "uid"), "FREMDUID"));
    expect((await giveBack(id, quelle, "INBOX")).body).toMatchObject({ ergebnis: "abgelegt", unveraendert: null });
    expect(await rows(id)).toMatchObject([{ ergebnis: "abgelegt", sha256_postfach: null, uid: null }]);
    await poll(quelle);
    expect(await archived("FREMDUID")).toBe(1);
  });

  it("hält nach einem abgelehnten Versuch eine andere Mail mit gleichem Kopf nicht für die eigene", async () => {
    const user = "gleicher-kopf@example.org";
    const quelle = await source(user);
    const raw = mailRoh(3, "kopf");
    const id = await archive(raw);
    p.konto(user).ablegenFehler = Object.assign(new Error("voll"), { serverResponseCode: "OVERQUOTA" });
    expect((await giveBack(id, quelle, "INBOX")).status).toBe(502);
    delete p.konto(user).ablegenFehler;
    p.einliefern(user, withText(raw, "FREMDKOPF"));
    expect((await giveBack(id, quelle, "INBOX")).body).toMatchObject({ ergebnis: "abgelegt", unveraendert: true });
    await poll(quelle);
    expect(await archived("FREMDKOPF")).toBe(1);
  });

  it("legt eine umgeschriebene Mail nach einem Absturz nicht noch einmal ab, hält ihre Fassung aber nicht für geprüft", async () => {
    const user = "absturz-um@example.org";
    const quelle = await source(user);
    const raw = mailRoh(4, "um");
    const id = await archive(raw);
    p.konto(user).umschreiben = rewrite;
    p.konto(user).abbruchNachAktion = true;
    expect((await giveBack(id, quelle)).status).toBe(502);
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "vorhanden", unveraendert: null });
    expect(p.konto(user).ordner.get(ZIEL)!.mails.size).toBe(1);
    expect((await rows(id)).map((r) => r.sha256_postfach)).toEqual([null, null]);
  });

  it("nimmt eine geprüft zurückgelesene Fassung in keinem Ordner noch einmal auf", async () => {
    const user = "fassung@example.org";
    const quelle = await source(user);
    const raw = withText(mailRoh(5, "fassung"), "MAILFASSUNG");
    const id = await archive(raw);
    p.konto(user).umschreiben = rewrite;
    expect((await giveBack(id, quelle)).body).toMatchObject({ ergebnis: "abgelegt", unveraendert: false });
    expect((await rows(id))[0]!.sha256_postfach).toBe(sha256Of(rewrite(raw)));
    // Jemand zieht sie in den Posteingang: neue Adresse, gleiche Fassung
    p.einliefern(user, rewrite(raw));
    expect(await poll(quelle)).toMatchObject({ neu: 0, doppelt: 1 });
    expect(await archived("MAILFASSUNG")).toBe(1);
  });

  it("archiviert an derselben Adresse anderen Inhalt, ohne Aktion", async () => {
    const user = "adresse@example.org";
    const quelle = await source(user);
    const id = await archive(mailRoh(6, "adresse"));
    expect((await giveBack(id, quelle, "INBOX")).status).toBe(201);
    p.konto(user).ordner.set("INBOX", p.neuerOrdner());
    p.einliefern(user, withText(mailRoh(7, "adresse"), "FREMDADRESSE"));
    await deleteAfterFetch(quelle);
    expect(await poll(quelle)).toMatchObject({ neu: 1 });
    expect(await archived("FREMDADRESSE")).toBe(1);
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
  });

  it("archiviert während des Speicherns lieber doppelt und lässt die Aktion weg", async () => {
    const user = "waehrend@example.org";
    const quelle = await source(user);
    const id = await archive(withText(mailRoh(8, "waehrend"), "MAILWAEHREND"));
    p.konto(user).umschreiben = rewrite;
    hook.load = async () => {
      delete hook.load;
      await deleteAfterFetch(quelle);
      await poll(quelle);
    };
    expect((await giveBack(id, quelle, "INBOX")).status).toBe(201);
    expect(await archived("MAILWAEHREND")).toBe(2);
    expect(await later(quelle)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(p.konto(user).ordner.get("INBOX")!.mails.size).toBe(1);
  });

  it("JMAP: hält der Server eine andere Mail mit gleicher Message-ID für dieselbe, bleibt sie unberührt", async () => {
    const raw = mailRoh(9, "jmap");
    const id = await archive(raw);
    const quelle = await source("j1@example.org", { art: "jmap", host: "jmap.example.org" });
    const other = j.add(withText(raw, "FREMDJMAP"), "projekte");
    j.state.unique = "message-id";
    const { status, body } = await giveBack(id, quelle, "ein");
    expect(status).toBe(502);
    expect(body.fehler).toContain("eine andere Mail mit derselben Kennung");
    expect(j.state.mails.get(other)!.mailboxIds).toEqual({ projekte: true });
    expect(await rows(id)).toMatchObject([{ ergebnis: "fehler", sha256_postfach: null, jmap_id: null }]);
    // Kommt sie später in den abgeholten Ordner, nimmt der Abruf sie auf
    j.add(withText(raw, "FREMDJMAP"), "ein");
    await poll(quelle);
    expect(await archived("FREMDJMAP")).toBe(1);
  });

  it.each(["ablage", "spam"])(
    "JMAP: holt eine vorhandene Mail aus „%s“, damit das Leeren sie nicht mitnimmt",
    async (from) => {
      if (from === "spam") j.state.mailboxes.push({ id: "spam", name: "Spam", role: "junk", parentId: null });
      const raw = mailRoh(10, from);
      const id = await archive(raw);
      const quelle = await source(`j2-${from}@example.org`, { art: "jmap", host: "jmap.example.org" });
      const known = j.add(raw, from);
      j.state.unique = true;
      expect(await giveBack(id, quelle, "projekte")).toMatchObject({ status: 200, body: { ergebnis: "vorhanden" } });
      expect(j.state.mails.get(known)!.mailboxIds).toEqual({ projekte: true });
      // Auch wenn sie zusätzlich schon im Zielordner liegt
      j.state.mails.get(known)!.mailboxIds[from] = true;
      await giveBack(id, quelle, "projekte");
      expect(j.state.mails.get(known)!.mailboxIds).toEqual({ projekte: true });
    },
  );

  it("sperrt den Ordner auch, wenn eine Quelle desselben Postfachs über JMAP dort löscht", async () => {
    const user = "beides@example.org";
    const imap = await source(user);
    const jmap = await source(user, { art: "jmap", host: "jmap.example.org" });
    await deleteAfterFetch(jmap);
    const id = await archive(mailRoh(11, "beides"));
    expect((await giveBack(id, imap, "INBOX")).status).toBe(409);
    expect((await giveBack(id, imap)).status).toBe(201);
  });

  it("startet neben einem laufenden Vorgang keinen zweiten, wie lange er auch dauert", async () => {
    const user = "lange@example.org";
    const quelle = await source(user);
    const id = await archive(mailRoh(12, "lange"));
    const running = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    hook.before = async () => {
      delete hook.before;
      running.resolve();
      await gate.promise;
    };
    const first = giveBack(id, quelle);
    await running.promise;
    await t.sql`update zurueckgelegte_mails set begonnen_am = now() - interval '1 hour' where dokument_id = ${id}`;
    expect((await giveBack(id, quelle)).status).toBe(409);
    await expect(t.sql`delete from zurueckgelegte_mails where dokument_id = ${id}`).rejects.toThrow("festgeschrieben");
    gate.resolve();
    expect((await first).status).toBe(201);
    expect(p.konto(user).ordner.get(ZIEL)!.mails.size).toBe(1);
    expect(await t.sql`select 1 from zuruecklegen_sperren`).toHaveLength(0);
  });

  it("nennt das Postfach in Verlauf, Nachweis und Export nur dem Inhaber mit Sitzung", async () => {
    const user = "ziel-geheim@example.org";
    const id = await archive(mailRoh(13, "geheim"));
    const quelle = await source(user);
    p.konto(user).ablegenFehler = new Error(`Ordner von ${user} gesperrt`);
    expect((await giveBack(id, quelle)).status).toBe(502);
    delete p.konto(user).ablegenFehler;
    expect((await giveBack(id, quelle)).status).toBe(201);
    const advisor = await zugangAnlegen(t, cookie, "steuer@example.org", { rolle: "steuerberatung" });
    const authorization = `Bearer ${await tokenAnlegen(t, cookie, "lesen")}`;
    const year = new Date().getFullYear();
    const exportPath = `/api/export?von=${year - 1}-01-01&bis=${year + 1}-12-31`;
    const returns = async (path: string, headers: Record<string, string>, as?: string) => {
      const res = await t.anfrage(path, { headers }, as);
      expect(res.status, path).toBe(200);
      if (!path.startsWith("/api/export")) return res.text();
      const log = strFromU8(unzipSync(new Uint8Array(await res.arrayBuffer()))["protokoll.csv"]!);
      return log
        .split("\r\n")
        .filter((l) => l.includes(";zurueckgelegte_mails;"))
        .join("\n");
    };
    for (const path of [`/api/dokumente/${id}/verlauf`, `/api/dokumente/${id}/nachweis`, exportPath]) {
      expect(await returns(path, {}, cookie), path).toContain(user);
      // Nachweis und Export bekommen API-Tokens gar nicht
      const byToken = path.endsWith("/verlauf") ? [await returns(path, { authorization })] : [];
      for (const seen of [await returns(path, {}, advisor), ...byToken]) {
        expect(seen, path).toContain("zurueckgelegte_mails");
        expect(seen, path).not.toContain(user);
        expect(seen, path).not.toContain(ZIEL);
      }
    }
  });

  it("legt ein Original mit Blindkopien nur nach Bestätigung ab, dann unverändert", async () => {
    const user = "bcc-ziel@example.org";
    const quelle = await source(user);
    const raw = Buffer.from(
      `From: anna@example.org\r\nTo: ${user}\r\nBcc: geheim@example.org\r\nSubject: b\r\nMessage-ID: <b@example.org>\r\n\r\nText`,
    );
    const id = await archive(raw);
    const refused = await giveBack(id, quelle);
    expect(refused).toMatchObject({ status: 409, body: { grund: "blindkopien" } });
    expect(JSON.stringify(refused.body)).not.toContain("geheim@");
    expect(p.konto(user).ordner.has(ZIEL)).toBe(false);
    expect(await rows(id)).toEqual([]);
    expect((await giveBack(id, quelle, undefined, { blindkopienBestaetigt: true })).status).toBe(201);
    const [stored] = [...p.konto(user).ordner.get(ZIEL)!.mails.values()];
    expect(Buffer.from(stored!.roh).equals(raw)).toBe(true);
    expect((await rows(id))[0]!.blindkopien_bestaetigt).toBe(true);
  });
});
