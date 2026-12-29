import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { REASON_MESSAGES } from "./check-connection.ts";
import { pollMailbox } from "./polling.ts";
import { jmapServer } from "./test-jmap.ts";

describe.skipIf(!testDatenbankUrl)("JMAP-Abruf gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  let quelle: string;
  const s = jmapServer();
  const keinImap = async () => {
    throw new Error("kein IMAP");
  };
  const holen = () => pollMailbox(t, t.schluessel, quelle, keinImap, { fetchRequest: s.abfragen });

  beforeAll(async () => {
    t = await testApp({ openMailbox: keinImap, fetchRequest: s.abfragen });
    cookie = (await t.registrieren("anna@example.org")).cookie;
    const res = await t.anfrage(
      "/api/quellen",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Stalwart",
          art: "jmap",
          host: "mail.example",
          port: 443,
          benutzer: "anna",
          passwort: "geheim",
        }),
      },
      cookie,
    );
    expect(res.status).toBe(201);
    quelle = (await res.json()).id;
    // Der erste Abruf lief schon (ohne Mails); die Tests beginnen wie bei einem frischen Postfach
    await t.abrufeAbwarten(quelle);
    await t.sql`update quellen set jmap_stand = null where id = ${quelle}`;
    s.zustand.aufrufe.length = 0;
    s.zustand.mitZugang.length = 0;
  });
  afterAll(() => t?.aufraeumen());

  it("holt beim ersten Abruf den ganzen Ordner, ohne andere Ordner, und merkt sich den Stand", async () => {
    s.anlegen("m1", 1);
    s.anlegen("m2", 2);
    s.anlegen("x1", 99, "spam");
    expect(await holen()).toEqual({ neu: 2, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    const [q] = await t.sql`select jmap_stand, letzter_fehler from quellen where id = ${quelle}`;
    expect(q).toEqual({ jmap_stand: "4", letzter_fehler: null });
    const [e] = await t.sql`select actor from audit_log where table_name = 'dokumente' order by seq desc limit 1`;
    expect(e!.actor).toBe("system:jmap:Stalwart");
  });

  it("holt danach nur, was neu ist oder in den Ordner verschoben wurde", async () => {
    s.zustand.aufrufe = [];
    s.anlegen("m3", 3);
    s.verschieben("x1", "posteingang");
    s.anlegen("x2", 98, "spam");
    expect(await holen()).toEqual({ neu: 2, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect(s.zustand.aufrufe).toContain("Email/changes");
    expect(s.zustand.aufrufe).not.toContain("Email/query");
    expect(await holen()).toEqual({ neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
  });

  it("holt den Ordner neu, wenn der Server die Änderungen nicht mehr kennt; doppelte zählen nur", async () => {
    s.zustand.keineAenderungen = true;
    expect(await holen()).toEqual({ neu: 0, doppelt: 4, anhaengeVorhanden: 0, fehler: null });
    s.zustand.keineAenderungen = false;
  });

  it("zählt eine leer gelieferte Mail als fehlend, nimmt die übrigen auf und holt sie später nach", async () => {
    const before = await t.sql`select count(*)::int as n from mails`;
    s.anlegen("l1", 71);
    s.anlegen("l2", 72);
    const mail = s.zustand.mails.get("l1")!;
    const { blob } = mail;
    mail.blob = new TextEncoder().encode("\r\n");
    for (const neu of [1, 0]) expect(await holen()).toMatchObject({ neu, fehler: null, refused: 1 });
    mail.blob = blob;
    expect(await holen()).toEqual({ neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
    expect((await t.sql`select count(*)::int as n from mails`)[0]!.n).toBe(before[0]!.n + 2);
  });

  it("hält einen Fehler fest, etwa ein falsches Passwort", async () => {
    await t.sql`update quellen set ciphertext = ${(await import("../crypto.ts")).encrypt(t.schluessel, Buffer.from("falsch"))} where id = ${quelle}`;
    expect(await holen()).toEqual({ neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: REASON_MESSAGES.anmeldung });
    const [q] = await t.sql`select letzter_fehler from quellen where id = ${quelle}`;
    expect(q!.letzter_fehler).toBe(REASON_MESSAGES.anmeldung);
  });
});
