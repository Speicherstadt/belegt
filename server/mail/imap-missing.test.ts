import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/* Mails, die ein IMAP-Server nicht herausgibt (missing-imap.ts): durch imapflow.ts gegen einen nachgebauten Server */

interface Mail {
  uid: number;
  roh: Buffer;
  /** Kommt ohne Inhalt, leer, nur mit Zeilenenden, mit NO, gedrosselt, in keiner Antwort mit Inhalt oder beendet die Verbindung */
  art?: "ohne" | "leer" | "leerzeilen" | "no" | "throttle" | "stumm" | "abriss";
}
interface Folder {
  uidValidity: number;
  mails: Mail[];
}
const server = {
  folders: new Map<string, Folder>(),
  /** Verbindung weg nach so vielen gelieferten Mails mit Inhalt */
  dropAfter: Number.POSITIVE_INFINITY,
  sort: (mails: Mail[]) => mails,
  commands: [] as string[],
  /** SEARCH endet mit OK, aber ohne Antwortzeile */
  searchSilent: false,
  onContent: null as null | ((uid: number) => Promise<unknown>),
};
const refusal = (extra = {}) => Object.assign(new Error("Command failed"), { responseStatus: "NO", ...extra });

vi.mock("imapflow", () => ({
  // biome-ignore lint/complexity/useArrowFunction: Konstruktor
  ImapFlow: vi.fn(function () {
    const open = { path: "INBOX" };
    const folder = () => server.folders.get(open.path)!;
    return {
      capabilities: new Map([["UIDPLUS", true]]),
      on: () => {},
      connect: async () => {},
      logout: async () => {},
      close: () => {},
      mailboxOpen: async (path: string) => {
        open.path = path;
        return { uidValidity: BigInt(folder().uidValidity) };
      },
      // Wie imapflow: wirft bei NO erst nach allen gelieferten Zeilen (commands/fetch.js)
      async *fetch(range: string, { source }: { source?: boolean }) {
        server.commands.push(`${source ? "Inhalt" : "UIDs"} ${range}`);
        const [from, to] = range.split(":").map((x) => (x === "*" ? Number.POSITIVE_INFINITY : Number(x)));
        const { mails } = folder();
        const last = mails.reduce((max, m) => Math.max(max, m.uid), 0);
        const chosen = mails.filter((m) => (m.uid >= from! && m.uid <= to!) || (to === Infinity && m.uid === last));
        if (!source) {
          for (const { uid } of chosen) yield { uid };
          return;
        }
        for (const m of server.sort([...chosen])) {
          if (m.art === "no" || m.art === "throttle" || m.art === "stumm") continue;
          if (m.art === "abriss" || --server.dropAfter < 0)
            throw Object.assign(new Error("Verbindung weg"), { code: "NoConnection" });
          await server.onContent?.(m.uid);
          const source = { ohne: undefined, leer: Buffer.alloc(0), leerzeilen: Buffer.from("\r\n \r\n") };
          yield { uid: m.uid, source: m.art && m.art in source ? source[m.art as keyof typeof source] : m.roh };
        }
        if (chosen.some((m) => m.art === "throttle")) throw refusal({ responseStatus: "BAD", code: "ETHROTTLE" });
        if (chosen.some((m) => m.art === "no")) throw refusal();
      },
      search: async ({ uid }: { uid: string }, { strict }: { strict?: boolean }) => {
        server.commands.push(`Suche ${uid}`);
        if (server.searchSilent && strict)
          throw Object.assign(new Error("no answer"), { code: "InvalidSearchResponse" });
        if (server.searchSilent) return [];
        return folder()
          .mails.filter((m) => m.uid === Number(uid))
          .map((m) => m.uid);
      },
      fetchOne: async (uid: string) => {
        const m = folder().mails.find((x) => x.uid === Number(uid));
        return m ? { uid: m.uid, source: m.roh } : false;
      },
      messageDelete: async (uid: string) => {
        folder().mails = folder().mails.filter((m) => m.uid !== Number(uid));
        return true;
      },
      list: async () => [...server.folders.keys()].map((path) => ({ path, name: path, parent: [], flags: new Set() })),
    };
  }),
}));
const { openImapMailbox: imapOeffnen } = await import("./imapflow.ts");
const { pollMailbox: abrufen, listMailboxSources: listen } = await import("./polling.ts");
const { NOTHING_ARRIVES } = await import("./fetch-folder.ts");
const { runMailboxActions } = await import("./run-actions.ts");
const { testApp } = await import("../test-app.ts");
const { testDatenbankUrl } = await import("../test-db.ts");

const raw = (key: string, n: number) =>
  Buffer.from(`From: a@x.de\r\nTo: b@x.de\r\nSubject: ${key} ${n}\r\nMessage-ID: <${key}-${n}@x>\r\n\r\nT ${n}`);
/** Mails 1 bis count, UID wie Nummer; art je Nummer */
const folder = (key: string, count: number, art: (n: number) => Mail["art"] = () => undefined): Folder => ({
  uidValidity: 1,
  mails: Array.from({ length: count }, (_, i) => ({ uid: i + 1, roh: raw(key, i + 1), art: art(i + 1) })),
});
const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

describe.skipIf(!testDatenbankUrl)("Fehlende Mails bei IMAP gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp({ openMailbox: imapOeffnen });
    cookie = (await t.registrieren("a@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());
  beforeEach(() => {
    server.dropAfter = Number.POSITIVE_INFINITY;
    server.sort = (m) => m;
    server.onContent = null;
    server.searchSilent = false;
  });

  const send = (method: string, path: string, body: unknown) =>
    t.anfrage(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, cookie);
  /** Legt die Quelle an einem leeren Postfach an, wie neu (letzter_erfolg null), und stellt dann folders bereit */
  async function source(name: string, folders: Record<string, Folder>, all = false, benutzer = name) {
    server.folders = new Map([["INBOX", { uidValidity: 1, mails: [] }]]);
    const res = await send("POST", "/api/quellen", {
      name,
      host: "h.example.org",
      benutzer,
      passwort: "geheim-1234",
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await t.abrufeAbwarten(id);
    await t.sql`update quellen set alle_ordner = ${all}, letzter_erfolg = null where id = ${id}`;
    server.folders = new Map(Object.entries(folders));
    return id;
  }
  const run = (id: string) => abrufen(t, t.schluessel, id, imapOeffnen);
  const archived = async (key: string) =>
    (await t.sql`select betreff from mails where betreff like ${`${key} %`}`)
      .map((x) => Number(String(x.betreff).split(" ")[1]))
      .toSorted((a, b) => a - b);
  const shown = async (id: string) => (await listen(t.db)).find((q) => q.id === id)!.refusedMails;
  const rows = async (id: string) =>
    (await t.sql`select uid::int, versuche from quellen_imap_fehlende where quelle_id = ${id} order by uid`).map(
      (r) => [r.uid, r.versuche] as [number, number],
    );
  const lastUid = async (id: string) =>
    Number(
      (
        await t.sql`select coalesce((select max(letzte_uid) from quellen_ordner where quelle_id = ${id}), letzte_uid) as uid
          from quellen where id = ${id}`
      )[0]!.uid,
    );

  describe.each([
    ["einem Ordner", false],
    ["allen Ordnern", true],
  ])("bei %s", (_, all) => {
    const key = (k: string) => `${k}${all ? "-alle" : ""}`;

    it.each(["ohne", "leer", "leerzeilen", "no", "stumm"] as const)(
      "hält eine Mail (%s) fest, zeigt die Zahl und holt sie nach",
      async (art) => {
        const k = key(art);
        const f = folder(k, 3, (n) => (n === 2 ? art : undefined));
        const id = await source(k, { INBOX: f }, all);
        expect(await run(id)).toMatchObject({ neu: 2, fehler: null, refused: 1 });
        // Spätere kommen weiter an, auch wenn die eine dauerhaft fehlt
        for (const uid of [4, 5]) {
          f.mails.push({ uid, roh: raw(k, uid) });
          expect(await run(id)).toMatchObject({ neu: 1, fehler: null, refused: 1 });
        }
        expect(await run(id)).toMatchObject({ neu: 0, doppelt: 0, fehler: null, refused: 1 });
        expect(await shown(id)).toBe(1);
        delete f.mails[1]!.art;
        expect(await run(id)).toEqual({ neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
        expect(await archived(k)).toEqual(range(5));
        expect(await rows(id)).toEqual([]);
      },
    );

    it("überspringt nichts, wenn der Server ungeordnet liefert und die Verbindung abreißt", async () => {
      const k = key("ungeordnet");
      const id = await source(k, { INBOX: folder(k, 6) }, all);
      server.sort = (m) => m.toReversed();
      server.dropAfter = 2;
      expect((await run(id)).fehler).toMatch(/nicht erreichbar/);
      expect(await archived(k)).toEqual([5, 6]);
      expect((await rows(id)).map(([uid]) => uid)).toEqual([1, 2, 3, 4]);
      // Noch nicht einzeln versucht: keine Zahl
      expect(await shown(id)).toBe(0);
      server.dropAfter = Number.POSITIVE_INFINITY;
      expect(await run(id)).toEqual({ neu: 4, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
      expect(await rows(id)).toEqual([]);
    });

    it("bleibt bei einer allgemeinen Störung ein Fehler und holt danach alles ohne Zutun", async () => {
      const k = key("stoerung");
      const f = folder(k, 25, () => "no");
      const id = await source(k, { INBOX: f }, all);
      for (const _lauf of range(4)) expect((await run(id)).fehler).toContain(NOTHING_ARRIVES);
      // Auch wenn das Postfach früher schon Mails brachte
      await t.sql`update quellen set letzter_erfolg = now() where id = ${id}`;
      expect((await run(id)).fehler).toContain(NOTHING_ARRIVES);
      expect(await shown(id)).toBe(25);
      for (const m of f.mails) delete m.art;
      expect(await run(id)).toEqual({ neu: 25, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
      expect(await archived(k)).toEqual(range(25));
    });

    it("meldet ein Postfach, aus dem noch nie etwas kam, bei jedem Abruf als Fehler", async () => {
      const k = key("nie");
      const id = await source(k, { INBOX: folder(k, 3, () => "ohne") }, all);
      for (const _lauf of range(3))
        expect(await run(id)).toMatchObject({ fehler: expect.stringContaining(NOTHING_ARRIVES), refused: 3 });
    });

    it("zeigt bei einem gesunden Postfach nur die Zahl, auch wenn viele dauerhaft fehlen", async () => {
      const k = key("gesund");
      const f = folder(k, 40, (n) => (n > 20 && n <= 32 ? "ohne" : undefined));
      const id = await source(k, { INBOX: f }, all);
      for (const _lauf of range(3)) expect((await run(id)).fehler).toBeNull();
      expect(await shown(id)).toBe(12);
      // Allein eine neue, kaputte
      f.mails.push({ uid: 41, roh: raw(k, 41), art: "no" });
      for (const _lauf of range(2)) expect(await run(id)).toMatchObject({ neu: 0, fehler: null, refused: 13 });
      // Was ankam, liegt nicht mehr im Ordner: Es kam aber schon etwas an
      f.mails = f.mails.filter((m) => m.art);
      expect(await run(id)).toMatchObject({ neu: 0, fehler: null, refused: 13 });
    });

    it("erkennt eine Störung auch bei einem eingespielten Postfach, bei jedem Abruf und mitten im Lauf", async () => {
      const k = key("eingespielt");
      const f = folder(k, 5);
      const id = await source(k, { INBOX: f }, all);
      expect((await run(id)).fehler).toBeNull();
      f.mails.push({ uid: 6, roh: raw(k, 6) }, { uid: 7, roh: raw(k, 7) });
      for (const m of f.mails) m.art = "no";
      for (const _lauf of range(3)) expect((await run(id)).fehler).toContain(NOTHING_ARRIVES);
      for (const m of f.mails) delete m.art;
      expect(await run(id)).toMatchObject({ neu: 2, fehler: null });
      // Nach der ersten neuen Mail gibt der Server nichts mehr heraus
      f.mails.push(...range(12).map((n) => ({ uid: 7 + n, roh: raw(k, 7 + n) })));
      server.onContent = async () => {
        for (const m of f.mails) m.art = "no";
      };
      expect(await run(id)).toMatchObject({ neu: 1, fehler: expect.stringContaining(NOTHING_ARRIVES) });
    });

    it("bleibt nach einem Abriss kurz vor Schluss nicht auf Fehler stehen", async () => {
      const k = key("schluss");
      const id = await source(k, { INBOX: folder(k, 5, (n) => (n === 5 ? "ohne" : undefined)) }, all);
      server.dropAfter = 4;
      expect((await run(id)).fehler).toMatch(/nicht erreichbar/);
      server.dropAfter = Number.POSITIVE_INFINITY;
      for (const _lauf of range(2)) expect(await run(id)).toMatchObject({ fehler: null, refused: 1 });
    });

    it("holt die übrigen, auch wenn eine fehlende jedes Mal die Verbindung beendet", async () => {
      const k = key("abriss");
      const f = folder(k, 5);
      const id = await source(k, { INBOX: f }, all);
      server.sort = (m) => m.toReversed();
      server.dropAfter = 1;
      await run(id);
      server.dropAfter = Number.POSITIVE_INFINITY;
      f.mails[0]!.art = "abriss";
      await run(id);
      // Der Fehler bleibt, solange die Mail die Verbindung beendet
      expect((await run(id)).fehler).toMatch(/nicht erreichbar/);
      expect(await archived(k)).toEqual([2, 3, 4, 5]);
      expect(await shown(id)).toBe(1);
    });

    it("vergisst nichts, wenn der Server auf die Suche nicht antwortet", async () => {
      const k = key("suche");
      const f = folder(k, 3, (n) => (n === 2 ? "ohne" : undefined));
      const id = await source(k, { INBOX: f }, all);
      server.searchSilent = true;
      expect(await run(id)).toMatchObject({ neu: 2, refused: 1 });
      delete f.mails[1]!.art;
      expect(await run(id)).toMatchObject({ neu: 1, fehler: null });
    });

    it("schreibt nichts mehr, wenn ein anderer Abruf die Sperre übernommen hat", async () => {
      const k = key("sperre");
      const id = await source(k, { INBOX: folder(k, 3, (n) => (n > 1 ? "ohne" : undefined)) }, all);
      server.onContent = async (uid) =>
        uid === 3 && (await t.sql`update abruf_sperren set inhaber = gen_random_uuid() where quelle_id = ${id}`);
      await run(id);
      expect(await lastUid(id)).toBe(1);
      expect(await rows(id)).toEqual([]);
      await t.sql`delete from abruf_sperren where quelle_id = ${id}`;
    });

    it("vergisst, was gelöscht ist, und beginnt nach neuer UIDVALIDITY von vorn", async () => {
      const k = key("weg");
      const f = folder(k, 4, (n) => (n < 3 ? "ohne" : undefined));
      const id = await source(k, { INBOX: f }, all);
      expect((await run(id)).refused).toBe(2);
      f.mails.shift();
      expect((await run(id)).refused).toBe(1);
      f.uidValidity = 2;
      f.mails = f.mails.map((m, i) => ({ uid: i + 1, roh: m.roh }));
      expect(await run(id)).toEqual({ neu: 1, doppelt: 2, anhaengeVorhanden: 0, fehler: null });
      expect(await rows(id)).toEqual([]);
    });

    it("trägt fehlende und Stand nur zusammen ein", async () => {
      const k = key("zusammen");
      const id = await source(k, { INBOX: folder(k, 3, (n) => (n === 2 ? "ohne" : undefined)) }, all);
      await t.sql.unsafe(`create function test_abbruch() returns trigger language plpgsql as $$ begin raise 'Abbruch'; end $$;
        create trigger test_abbruch before insert on quellen_imap_fehlende for each row execute function test_abbruch()`);
      try {
        expect((await run(id)).fehler).toMatch(/Datenbank/);
        expect(await lastUid(id)).toBe(1);
      } finally {
        await t.sql.unsafe("drop function test_abbruch cascade");
      }
      expect(await run(id)).toMatchObject({ neu: 0, doppelt: 1, fehler: null, refused: 1 });
      expect(await lastUid(id)).toBe(3);
      expect(await archived(k)).toEqual([1, 3]);
    });
  });

  it("zählt Drosselung nicht als Versuch, einen Abriss schon", async () => {
    const f = folder("drossel", 3, (n) => (n === 2 ? "ohne" : undefined));
    const id = await source("drossel", { INBOX: f });
    await run(id);
    f.mails[1]!.art = "throttle";
    expect((await run(id)).fehler).not.toBeNull();
    f.mails[1]!.art = "ohne";
    server.dropAfter = 0;
    expect((await run(id)).fehler).toMatch(/nicht erreichbar/);
    expect(await rows(id)).toEqual([[2, 2]]);
  });

  it("versucht andere zuerst, wenn viele nacheinander fehlen, und kommt so an die übrigen", async () => {
    const id = await source("viele", { INBOX: folder("viele", 60, (n) => (n <= 25 ? "no" : undefined)) });
    // Der Server lehnt den ganzen Befehl ab und liefert nichts: Alles kommt einzeln
    server.sort = (m) => (m.length > 1 ? [] : m);
    const runs = [await run(id), await run(id), await run(id)];
    expect(runs.map((r) => [r.neu, r.fehler])).toEqual([
      [0, NOTHING_ARRIVES],
      [0, NOTHING_ARRIVES],
      [35, null],
    ]);
    expect(await archived("viele")).toEqual(range(60).slice(25));
    expect(await shown(id)).toBe(25);
  });

  it("trägt 50.000 neue Mails nach NO auf die erste ein, und die nächsten Abrufe kommen voran", async () => {
    const id = await source("masse", { INBOX: folder("masse", 50_000, (n) => (n === 1 ? "no" : undefined)) });
    server.sort = (m) => (m.length > 1 ? [] : m);
    for (const done of [20, 40, 60]) {
      server.dropAfter = 20;
      expect((await run(id)).fehler).toMatch(/nicht erreichbar/);
      expect(await archived("masse")).toHaveLength(done);
      expect(await rows(id)).toHaveLength(50_000 - done);
    }
    expect(await lastUid(id)).toBe(50_000);
    const [{ n }] =
      (await t.sql`select count(*)::int as n from audit_log where table_name = 'quellen_imap_fehlende'`) as unknown as [
        { n: number },
      ];
    expect(n).toBe(0);
  }, 60_000);

  it("braucht ohne fehlende Mails keinen Befehl mehr als bisher", async () => {
    const f = folder("ruhig", 2);
    const id = await source("ruhig", { INBOX: f });
    server.commands = [];
    await run(id);
    await run(id);
    f.mails.push({ uid: 3, roh: raw("ruhig", 3) });
    await run(id);
    expect(server.commands).toEqual(["UIDs 1:*", "Inhalt 1:*", "UIDs 3:*", "UIDs 3:*", "Inhalt 3:*"]);
  });

  it("löscht nachgeholte Mails im Postfach wie neue, fehlende nie", async () => {
    const f = folder("aktion", 3, (n) => (n === 2 ? "ohne" : undefined));
    const id = await source("aktion", { INBOX: f });
    await t.sql`update quellen set aktion = 'loeschen', loeschen_bestaetigt_von = 'x', loeschen_bestaetigt_am = now(),
      loeschen_warte_stunden = 1 where id = ${id}`;
    const later = () => runMailboxActions(t, t.schluessel, id, imapOeffnen, { now: new Date(Date.now() + 90_000_000) });
    await run(id);
    await later();
    expect(f.mails.map((m) => m.uid)).toEqual([2]);
    delete f.mails[0]!.art;
    expect((await run(id)).neu).toBe(1);
    await later();
    expect(f.mails).toEqual([]);
    expect(await archived("aktion")).toEqual([1, 2, 3]);
  });

  it("löscht eine leer gelieferte Mail nicht im Postfach, auch keine, die früher leer archiviert wurde", async () => {
    const f = folder("leerweg", 3, (n) => (n === 2 ? "leer" : undefined));
    const id = await source("leerweg", { INBOX: f });
    await t.sql`update quellen set aktion = 'loeschen', loeschen_bestaetigt_von = 'x', loeschen_bestaetigt_am = now(),
      loeschen_warte_stunden = 1 where id = ${id}`;
    await run(id);
    // So stand sie im Archiv, bevor Belegt leere Mails zurückwies; das Postfach liefert sie weiter leer
    const empty = Buffer.alloc(0);
    f.mails[1]!.roh = empty;
    const sha256 = await t.speicher.speichern(empty);
    const [d] = await t.sql`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
      values (${sha256}, 0, 'message/rfc822', 'Mail.eml', 'mail') returning id`;
    await t.sql`insert into mails (dokument_id, an, verweise, betreff, text) values (${d!.id}, '{}', '{}', '', '')`;
    await t.sql`insert into postfach_mails (quelle_id, dokument_id, sha256, ordner, uid_validity, uid, archiviert_am)
      values (${id}, ${d!.id}, ${sha256}, 'INBOX', 1, 2, now())`;
    const now = new Date(Date.now() + 90_000_000);
    expect(await runMailboxActions(t, t.schluessel, id, imapOeffnen, { now })).toMatchObject({
      ausgefuehrt: 2,
      fehler: 1,
    });
    expect(f.mails.map((m) => m.uid)).toEqual([2]);
    const [log] = await t.sql`select meldung from postfach_aktionen where quelle_id = ${id} and uid = 2`;
    expect(log!.meldung).toMatch(/leer/);
  });

  it("nimmt eine nachgeholte Mail, die schon im Archiv liegt, nicht doppelt auf", async () => {
    const f = folder("doppelt", 2, (n) => (n === 2 ? "ohne" : undefined));
    const id = await source("doppelt", { INBOX: f });
    await run(id);
    f.mails[1] = { uid: 2, roh: f.mails[0]!.roh };
    expect(await run(id)).toMatchObject({ neu: 0, doppelt: 1, fehler: null });
    expect(await archived("doppelt")).toEqual([1]);
  });

  it("hört beim Nachholen auf, sobald das Postfach deaktiviert ist, und macht danach dort weiter", async () => {
    const f = folder("inaktiv", 5, (n) => (n < 5 ? "ohne" : undefined));
    const id = await source("inaktiv", { INBOX: f });
    await run(id);
    for (const m of f.mails) delete m.art;
    server.onContent = async (uid) => uid === 3 && (await send("POST", `/api/quellen/${id}/deaktivieren`, {}));
    expect(await run(id)).toMatchObject({ neu: 2, deaktiviert: true });
    server.onContent = null;
    expect((await rows(id)).map(([uid]) => uid)).toEqual([3, 4]);
    await send("POST", `/api/quellen/${id}/aktivieren`, {});
    expect(await run(id)).toMatchObject({ neu: 2, fehler: null });
    expect(await archived("inaktiv")).toEqual(range(5));
  });

  it("vergisst fehlende, wenn die Quelle auf einen anderen Ordner zeigt", async () => {
    const bad = (n: number) => (n === 1 ? ("ohne" as const) : undefined);
    const id = await source("umzug", { INBOX: folder("umzug", 2, bad), Neu: folder("umzug-neu", 2) });
    expect((await run(id)).refused).toBe(1);
    expect((await send("PATCH", `/api/quellen/${id}`, { ordner: "Neu" })).status).toBe(200);
    expect(await shown(id)).toBe(0);
    expect(await run(id)).toEqual({ neu: 2, doppelt: 0, anhaengeVorhanden: 0, fehler: null });
  });

  it("zählt Ordner nicht mehr, die es nicht mehr gibt oder die ausgenommen sind", async () => {
    const bad = (n: number) => (n === 1 ? ("ohne" as const) : undefined);
    const folders = { INBOX: folder("oi", 2), A: folder("oa", 2, bad), B: folder("ob", 2, bad) };
    const id = await source("ordner", folders, true);
    expect((await run(id)).refused).toBe(2);
    server.folders.delete("A");
    expect((await run(id)).refused).toBe(1);
    await t.sql`update quellen_ordner set ausgenommen = true where quelle_id = ${id} and ordner = 'B'`;
    expect(await shown(id)).toBe(0);
    // Kommt der Ordner wieder dazu, fehlt sie nicht still
    await run(id);
    expect(await shown(id)).toBe(1);
    folders.B.mails[0]!.art = undefined;
    expect((await run(id)).neu).toBe(1);
  });

  it("zählt nicht mehr, was eine später angelegte Quelle desselben Postfachs geholt hat", async () => {
    const f = folder("neu", 3, (n) => (n === 2 ? "ohne" : undefined));
    const alt = await source("neu-alt", { INBOX: f }, false, "gleich@example.org");
    await run(alt);
    await t.sql`update quellen set aktiv = false where id = ${alt}`;
    const neu = await source("neu-neu", { INBOX: f }, true, "gleich@example.org");
    const fremd = await source("neu-fremd", { INBOX: folder("fremd", 3) });
    await run(fremd);
    server.folders = new Map([["INBOX", f]]);
    await run(neu);
    // Auch der neuen fehlt sie: Beide zählen sie
    expect([await shown(alt), await shown(neu)]).toEqual([1, 1]);
    delete f.mails[1]!.art;
    await run(neu);
    expect([await shown(alt), await shown(neu)]).toEqual([0, 0]);
  });
});
