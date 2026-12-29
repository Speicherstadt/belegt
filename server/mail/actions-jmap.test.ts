import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { runMailboxActions } from "./run-actions.ts";
import { rawEmail } from "./test-mailboxes.ts";

/*
 * Aktionen nach dem Abholen über JMAP gegen einen nachgebauten Server über HTTP (node:http, Port vom System): Email/set
 * mit keywords, mailboxIds und destroy nach RFC 8621, 4.6; Email/get meldet unbekannte IDs in notFound.
 */
interface Mail {
  blob: Uint8Array;
  mailboxIds: Record<string, true>;
  keywords: Record<string, true>;
}

function jmapServer() {
  const serverState = {
    mails: new Map<string, Mail>(),
    revision: 1,
    log: [] as { revision: number; id: string }[],
    sets: [] as unknown[],
    /** Email/set lehnt Änderungen mit diesem Typ ab */
    rejectWith: null as string | null,
  };
  const mailboxList = [
    { id: "posteingang", name: "Posteingang", role: "inbox" },
    { id: "archiv", name: "Archiv", role: "archive" },
    { id: "wichtig", name: "Wichtig", role: null },
    // Gleichnamige Ordner unter verschiedenen Eltern (RFC 8621, 2: eindeutig nur unter Geschwistern)
    { id: "projekte", name: "Projekte", role: null },
    { id: "projekte-archiv", name: "Archiv", role: null, parentId: "projekte" },
    { id: "ablage", name: "Ablage", role: "trash" },
  ];
  const addMail = (id: string, blob: Uint8Array, extraMailboxes: string[] = []) => {
    const mailboxIds: Record<string, true> = { posteingang: true };
    for (const extra of extraMailboxes) mailboxIds[extra] = true;
    serverState.mails.set(id, { blob, mailboxIds, keywords: {} });
    serverState.log.push({ revision: ++serverState.revision, id });
  };
  const respond = (name: string, args: Record<string, unknown>) => {
    if (name === "Mailbox/get") return { list: mailboxList };
    if (name === "Email/get") {
      const ids = args.ids as string[];
      return {
        state: String(serverState.revision),
        list: ids
          .filter((i) => serverState.mails.has(i))
          .map((i) => ({ id: i, blobId: i, mailboxIds: serverState.mails.get(i)!.mailboxIds })),
        notFound: ids.filter((i) => !serverState.mails.has(i)),
      };
    }
    if (name === "Email/query") {
      const ids = [...serverState.mails]
        .filter(([, m]) => m.mailboxIds[(args.filter as { inMailbox: string }).inMailbox])
        .map(([i]) => i);
      return { ids, position: 0, total: ids.length };
    }
    if (name === "Email/changes") {
      const created = serverState.log.filter((l) => l.revision > Number(args.sinceState)).map((l) => l.id);
      return {
        created: created,
        updated: [],
        destroyed: [],
        newState: String(serverState.revision),
        hasMoreChanges: false,
      };
    }
    if (name === "Email/set") {
      serverState.sets.push({ update: args.update, destroy: args.destroy });
      const updated: Record<string, null> = {};
      const notUpdated: Record<string, { type: string }> = {};
      for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Record<string, unknown>>)) {
        const m = serverState.mails.get(id);
        if (!m || serverState.rejectWith) {
          notUpdated[id] = { type: serverState.rejectWith ?? "notFound" };
          continue;
        }
        for (const [path, value] of Object.entries(patch)) {
          const [field, key] = path.split("/") as ["keywords" | "mailboxIds", string];
          if (value === true) m[field][key] = true;
          else delete m[field][key];
        }
        updated[id] = null;
      }
      const destroyed: string[] = [];
      const notDestroyed: Record<string, { type: string }> = {};
      for (const id of (args.destroy ?? []) as string[]) {
        if (serverState.mails.delete(id)) destroyed.push(id);
        else notDestroyed[id] = { type: "notFound" };
      }
      return { updated, notUpdated, destroyed, notDestroyed };
    }
    throw new Error(`unbekannt: ${name}`);
  };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.headers.authorization !== `Basic ${Buffer.from("anna:geheim").toString("base64")}`) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://x");
    const send = (data: unknown) =>
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (url.pathname === "/.well-known/jmap")
      return send({
        apiUrl: "/jmap/api",
        downloadUrl: "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
        primaryAccounts: { "urn:ietf:params:jmap:mail": "konto1" },
      });
    if (url.pathname.startsWith("/jmap/download/konto1/")) {
      const m = serverState.mails.get(decodeURIComponent(url.pathname.split("/")[4]!));
      if (!m) return res.writeHead(404).end();
      return res.writeHead(200).end(Buffer.from(m.blob));
    }
    const { methodCalls } = JSON.parse(Buffer.concat(chunks).toString()) as {
      methodCalls: [string, Record<string, unknown>, string][];
    };
    send({ methodResponses: methodCalls.map(([name, args, id]) => [name, respond(name, args), id]) });
  });
  return { serverState, addMail, server };
}

describe.skipIf(!testDatenbankUrl)("Aktionen im Postfach über JMAP", () => {
  const j = jmapServer();
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  let port: number;
  const request = (path: string, init: RequestInit = {}) => t.anfrage(path, init, cookie);
  const json = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  async function source(name: string) {
    const res = await request(
      "/api/quellen",
      json({ name, art: "jmap", host: "127.0.0.1", port, tls: false, benutzer: "anna", passwort: "geheim" }),
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await t.abrufeAbwarten(id);
    return id;
  }
  const configure = (id: string, aktion: Record<string, unknown>) => request(`/api/quellen/${id}/aktion`, json(aktion));
  const pollMailbox = async (id: string) => (await request(`/api/quellen/${id}/abrufen`, { method: "POST" })).json();
  const noImap = async () => {
    throw new Error("kein IMAP");
  };
  const runActions = (id: string, now = new Date()) =>
    runMailboxActions({ db: t.db, speicher: t.speicher }, t.schluessel, id, noImap, { now });

  beforeAll(async () => {
    await new Promise<void>((done) => j.server.listen(0, "127.0.0.1", done));
    port = (j.server.address() as AddressInfo).port;
    t = await testApp({ openMailbox: noImap });
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(async () => {
    await t?.aufraeumen();
    await new Promise((done) => j.server.close(done));
  });

  it("markiert als gelesen und mit Flagge über Schlüsselwörter, einmal je Mail", async () => {
    const id = await source("jmap-gelesen");
    await configure(id, { aktion: "gelesen" });
    j.addMail("m1", rawEmail(1, "jmap-aktion"));
    expect(await pollMailbox(id)).toEqual({ neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(j.serverState.mails.get("m1")!.keywords).toEqual({ $seen: true });
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(j.serverState.sets).toEqual([{ update: { m1: { "keywords/$seen": true } }, destroy: undefined }]);

    await configure(id, { aktion: "markieren" });
    j.addMail("m2", rawEmail(2, "jmap-aktion"));
    await pollMailbox(id);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(j.serverState.mails.get("m2")!.keywords).toEqual({ $flagged: true });
    const [e] =
      await t.sql`select jmap_id, uid from postfach_aktionen where quelle_id = ${id} order by zeit desc limit 1`;
    expect(e).toEqual({ jmap_id: "m2", uid: null });
  });

  it("verschiebt in einen Ordner, den es gibt, und lässt andere Ordner der Mail stehen", async () => {
    j.serverState.mails.clear();
    const id = await source("jmap-verschieben");
    expect(await (await request(`/api/quellen/${id}/ordner`)).json()).toEqual({
      ordner: [
        { id: "posteingang", pfad: "Posteingang", papierkorb: false },
        { id: "archiv", pfad: "Archiv", papierkorb: false },
        { id: "wichtig", pfad: "Wichtig", papierkorb: false },
        { id: "projekte", pfad: "Projekte", papierkorb: false },
        { id: "projekte-archiv", pfad: "Projekte/Archiv", papierkorb: false },
        { id: "ablage", pfad: "Ablage", papierkorb: true },
      ],
    });
    expect((await configure(id, { aktion: "verschieben", ziel: "gibtesnicht" })).status).toBe(400);
    // Der Name allein reicht nicht, gewählt wird über die Mailbox-ID
    expect((await configure(id, { aktion: "verschieben", ziel: "Archiv" })).status).toBe(400);
    // Die Mailbox mit der Rolle trash ist ein Papierkorb: Verschieben dorthin ist Löschen
    expect((await configure(id, { aktion: "verschieben", ziel: "ablage" })).status).toBe(400);
    expect((await configure(id, { aktion: "verschieben", ziel: "archiv" })).status).toBe(200);
    j.addMail("m3", rawEmail(3, "jmap-aktion"), ["wichtig"]);
    await pollMailbox(id);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(j.serverState.mails.get("m3")!.mailboxIds).toEqual({ wichtig: true, archiv: true });
  });

  it("wählt den Zielordner über seine ID, auch wenn es den Namen mehrfach gibt", async () => {
    j.serverState.mails.clear();
    const id = await source("jmap-gleichnamig");
    const { ordner: folders } = await (await request(`/api/quellen/${id}/ordner`)).json();
    expect(folders).toContainEqual(expect.objectContaining({ id: "projekte-archiv", pfad: "Projekte/Archiv" }));
    expect(folders).toContainEqual(expect.objectContaining({ id: "archiv", pfad: "Archiv" }));
    expect((await configure(id, { aktion: "verschieben", ziel: "projekte-archiv" })).status).toBe(200);
    j.addMail("m10", rawEmail(10, "jmap-aktion"));
    await pollMailbox(id);
    expect(await runActions(id)).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
    expect(j.serverState.mails.get("m10")!.mailboxIds).toEqual({ "projekte-archiv": true });
    const [e] = await t.sql`select ziel from postfach_aktionen where quelle_id = ${id}`;
    expect(e!.ziel).toBe("Projekte/Archiv");
  });

  it("hält eine abgelehnte Änderung als Fehler fest und lässt eine verschwundene Mail aus", async () => {
    j.serverState.mails.clear();
    const id = await source("jmap-fehler");
    await configure(id, { aktion: "markieren" });
    j.addMail("m4", rawEmail(4, "jmap-aktion"));
    j.addMail("m5", rawEmail(5, "jmap-aktion"));
    await pollMailbox(id);
    j.serverState.mails.delete("m5");
    j.serverState.rejectWith = "forbidden";
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 1, fehler: 1 });
    j.serverState.rejectWith = null;
    const errors = await t.sql`select meldung from postfach_aktionen where quelle_id = ${id} and ergebnis = 'fehler'`;
    expect(errors).toEqual([{ meldung: "JMAP: forbidden" }]);
    expect(await runActions(id, new Date(Date.now() + 3_600_000))).toEqual({ ausgefuehrt: 1, entfallen: 0, fehler: 0 });
  });

  it("löscht mit destroy erst nach der Wartezeit und nur bei gleichem Inhalt", async () => {
    j.serverState.mails.clear();
    const id = await source("jmap-loeschen");
    await configure(id, { aktion: "loeschen", warteStunden: 24, loeschenBestaetigt: true });
    j.addMail("m6", rawEmail(6, "jmap-aktion"));
    j.addMail("m7", rawEmail(7, "jmap-aktion"));
    await pollMailbox(id);
    // m7 hat danach im Postfach einen anderen Inhalt als das Original im Archiv: bleibt stehen
    j.serverState.mails.get("m7")!.blob = rawEmail(8, "jmap-aktion");
    expect(await runActions(id)).toEqual({ ausgefuehrt: 0, entfallen: 0, fehler: 0 });
    expect(j.serverState.mails.has("m6")).toBe(true);
    expect(await runActions(id, new Date(Date.now() + 25 * 3_600_000))).toEqual({
      ausgefuehrt: 1,
      entfallen: 0,
      fehler: 1,
    });
    expect(j.serverState.mails.has("m6")).toBe(false);
    expect(j.serverState.mails.has("m7")).toBe(true);
    expect(j.serverState.sets.at(-1)).toEqual({ update: undefined, destroy: ["m6"] });
  });

  it("nimmt beim Löschen eine Mail, die auch in anderen Ordnern liegt, nur aus dem abgeholten Ordner", async () => {
    j.serverState.mails.clear();
    const id = await source("jmap-loeschen-mehrere");
    await configure(id, { aktion: "loeschen", warteStunden: 1, loeschenBestaetigt: true });
    j.addMail("m9", rawEmail(9, "jmap-aktion"), ["wichtig"]);
    await pollMailbox(id);
    expect(await runActions(id, new Date(Date.now() + 2 * 3_600_000))).toEqual({
      ausgefuehrt: 1,
      entfallen: 0,
      fehler: 0,
    });
    expect(j.serverState.mails.get("m9")?.mailboxIds).toEqual({ wichtig: true });
    expect(j.serverState.sets.at(-1)).toEqual({
      update: { m9: { "mailboxIds/posteingang": null } },
      destroy: undefined,
    });
  });
});
