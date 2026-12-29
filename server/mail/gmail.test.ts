import { describe, expect, it, vi } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { googleToken } from "./google-key.ts";
import { googleCompanyTest } from "./test-company.ts";
import { testKeyFile } from "./test-google.ts";

/* Was den Abruf über die Gmail API stört: Abbruch, Begrenzung, verfallener Verlauf, einzelne kaputte Mails */
describe.skipIf(!testDatenbankUrl)("Abruf über die Gmail API", () => {
  const c = googleCompanyTest();
  const { einrichten, verbinden, abrufen, anzahl } = c;
  const anna = "anna@firma.example";
  const geladen = () => c.google.stand.anfragen.filter((a) => a.includes("format=raw")).length;
  const vorbereiten = async (mails: number) => {
    await einrichten();
    await verbinden(anna, "alle");
    c.google.stand.anfragen.length = 0;
    return Array.from({ length: mails }, (_, i) => c.google.einliefern(anna, c.google.rawEmail(i + 1)));
  };

  it("macht nach einem Abbruch dort weiter, ohne etwas auszulassen oder noch einmal zu laden", async () => {
    await vorbereiten(5);
    const zahl = { n: 0 };
    // Ab der dritten Mail ist die Verbindung weg
    const abfragen = c.google.abfragen;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw") && ++zahl.n >= 3)
        throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } });
      return abfragen(url, init);
    };
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 2, fehler: null, refused: 3 }]);
    c.google.abfragen = abfragen;
    c.google.einliefern(anna, c.google.rawEmail(6));
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 4, doppelt: 0, fehler: null }]);
    expect(geladen()).toBe(6);
  });

  it("wartet, wenn Google begrenzt, und gibt nach mehreren Versuchen mit klarer Meldung auf", async () => {
    await vorbereiten(1);
    c.google.stand.vorher.push(c.google.begrenzt(), c.google.begrenzt());
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
    expect(c.pausen).toHaveLength(2);
    expect(c.pausen[1]).toBeGreaterThan(c.pausen[0]!);
    c.google.stand.vorher.push(...Array.from({ length: 20 }, () => c.google.begrenzt()));
    const [r] = Object.values(await abrufen());
    expect(r!.fehler).toMatch(/begrenzt/);
  });

  it("liest die Liste neu, wenn Google den Verlauf nicht mehr kennt, und lädt nur, was fehlt", async () => {
    await vorbereiten(3);
    await abrufen();
    c.google.einliefern(anna, c.google.rawEmail(9));
    c.google.postfaecher.get(anna)!.abVerlauf = 10_000;
    c.google.stand.anfragen.length = 0;
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, doppelt: 0, fehler: null }]);
    expect(geladen()).toBe(1);
  });

  it("lässt wegen einer Mail, die Google nicht hergibt, die übrigen nicht aus und versucht sie wieder", async () => {
    const [, zweite] = await vorbereiten(3);
    c.google.stand.kaputt.add(zweite!);
    const [r] = Object.values(await abrufen());
    expect(r).toMatchObject({ neu: 2, fehler: null, refused: 1 });
    c.google.stand.kaputt.clear();
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
    expect(await anzahl("mails")).toBe(3);
  });

  it("zählt auch eine Mail, zu der Google den Zugriff verweigert, solange das Postfach offen ist", async () => {
    const [, zweite] = await vorbereiten(3);
    const abfragen = c.google.abfragen;
    const gesperrt = { alles: false };
    c.google.abfragen = async (url, init) =>
      url.includes(`messages/${zweite}`) || (gesperrt.alles && url.includes("gmail.googleapis.com"))
        ? Response.json({ error: { code: 403, errors: [{ reason: "forbidden" }] } }, { status: 403 })
        : abfragen(url, init);
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 2, fehler: null, refused: 1 }]);
    gesperrt.alles = true;
    expect(Object.values(await abrufen())[0]!.fehler).toMatch(/lässt Belegt nicht in dieses Postfach/);
  });

  it("überspringt, was zwischen Liste und Abholen gelöscht wurde", async () => {
    const [erste] = await vorbereiten(2);
    const abfragen = c.google.abfragen;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw")) c.google.postfaecher.get(anna)!.mails.delete(erste!);
      return abfragen(url, init);
    };
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
  });

  it("holt vor dem Ablauf ein neues Token, denn ein erster Abruf dauert länger als eine Stunde", async () => {
    await vorbereiten(3);
    c.abschnittMs = 24 * 3_600_000;
    const jetzt = vi.spyOn(Date, "now");
    const start = performance.timeOrigin + performance.now();
    const versatz = { ms: 0 };
    jetzt.mockImplementation(() => Math.floor(start + versatz.ms));
    const abfragen = c.google.abfragen;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw")) versatz.ms += 40 * 60_000;
      return abfragen(url, init);
    };
    c.google.stand.anfragen.length = 0;
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 3, fehler: null }]);
    expect(c.google.stand.anfragen.filter((a) => a.includes("/token")).length).toBeGreaterThan(1);
  });

  const haengt = (ids: string[]) => {
    const { abfragen } = c.google;
    c.google.abfragen = async (url, init) => {
      if (url.includes("format=raw") && ids.some((id) => url.includes(id)))
        throw new DOMException("The operation timed out.", "TimeoutError");
      return abfragen(url, init);
    };
    return () => {
      c.google.abfragen = abfragen;
    };
  };
  const zeile = async () => (await c.t.sql`select letzter_fehler, abruf_unfertig, letzter_erfolg from quellen`)[0]!;

  it("macht nach einer Mail weiter, deren Abruf jedes Mal in die Zeitgrenze läuft; sie bleibt am Postfach sichtbar", async () => {
    const ids = await vorbereiten(3);
    const zurueck = haengt([ids[1]!]);
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 2, fehler: null, refused: 1 }]);
    c.google.einliefern(anna, c.google.rawEmail(8));
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null, refused: 1 }]);
    // Das Postfach gilt als abgerufen, sonst meldete die Benachrichtigung es nach zwei Tagen; die Mail steht für sich
    expect(await zeile()).toMatchObject({ letzter_fehler: null, letzter_erfolg: expect.anything() });
    const sichtbar = async () => [
      (await (await c.senden("GET", "/api/quellen")).json())[0].refusedMails,
      (await (await c.senden("GET", "/api/start")).json()).quellen.postfaecher[0].refusedMails,
    ];
    expect(await sichtbar()).toEqual([1, 1]);
    zurueck();
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, fehler: null }]);
    expect(await sichtbar()).toEqual([0, 0]);
    expect(await anzahl("mails")).toBe(4);
  });

  it("zählt eine Mail nicht mehr als fehlend, sobald eine andere Quelle desselben Postfachs sie geholt hat", async () => {
    await einrichten();
    await verbinden(anna, ["posteingang"]);
    const [erste, zweite] = [1, 2].map((n) => c.google.einliefern(anna, c.google.rawEmail(n)));
    for (const id of [erste!, zweite!]) c.google.stand.kaputt.add(id);
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 0, refused: 2 }]);
    // Statt des Posteingangs jetzt alle Mails: Die alte Quelle fragt nie wieder nach
    const quellen = async () =>
      (await (await c.senden("GET", "/api/quellen")).json()) as { id: string; aktiv: boolean; refusedMails: number }[];
    await c.senden("POST", `/api/quellen/${(await quellen())[0]!.id}/deaktivieren`);
    await verbinden(anna, "alle");
    c.google.stand.kaputt.delete(erste!);
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, refused: 1 }]);
    expect((await quellen()).map((q) => [q.aktiv, q.refusedMails])).toEqual([
      [false, 1],
      [true, 1],
    ]);
    c.google.stand.kaputt.clear();
    await abrufen();
    expect((await quellen()).map((q) => q.refusedMails)).toEqual([0, 0]);
  });

  it("zählt weiter, wenn nur ein anderes Postfach dieselbe Kennung geholt hat", async () => {
    await vorbereiten(0);
    await verbinden("bernd@firma.example", "alle");
    const id = c.google.einliefern(anna, c.google.rawEmail(1));
    c.google.stand.kaputt.add(id);
    await abrufen();
    await c.t.sql`insert into quellen_gmail_mails (quelle_id, gmail_id, geholt, pruefen)
      select id, ${id}, true, false from quellen where benutzer = 'bernd@firma.example'`;
    const quellen = (await (await c.senden("GET", "/api/quellen")).json()) as {
      benutzer: string;
      refusedMails: number;
    }[];
    expect(quellen.find((q) => q.benutzer === anna)!.refusedMails).toBe(1);
  });

  it.each(["", "\r\n"])(
    "nimmt eine leer gelieferte Mail nicht auf (%j), sondern zeigt sie als fehlend",
    async (leer) => {
      await vorbereiten(2);
      c.google.einliefern(anna, new TextEncoder().encode(leer));
      expect(Object.values(await abrufen())).toMatchObject([{ neu: 2, fehler: null, refused: 1 }]);
      expect(await anzahl("mails")).toBe(2);
    },
  );

  it("nimmt Gescheiterte zuletzt dran: Auch wenn sie den ganzen Abschnitt füllen, kommen die übrigen", async () => {
    const ids = await vorbereiten(5);
    c.abschnittMs = 0;
    haengt(ids.slice(1));
    for (const _ of ids) await abrufen();
    expect(await anzahl("mails")).toBe(1);
  });

  it("bricht erst nach zehn Fehlern in Folge ab, nicht nach zehn insgesamt", async () => {
    const ids = await vorbereiten(24);
    for (const [i, id] of ids.entries()) if (i % 2) c.google.stand.kaputt.add(id);
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 12, fehler: null, refused: 12 }]);
    // Google gibt gar nichts mehr her: nicht das ganze Postfach durchprobieren
    c.google.stand.anfragen.length = 0;
    for (const n of Array.from({ length: 15 }, (_, i) => i))
      c.google.stand.kaputt.add(c.google.einliefern(anna, c.google.rawEmail(100 + n)));
    expect(Object.values(await abrufen())).toMatchObject([
      { neu: 0, fehler: "Google gibt gerade keine Mails heraus; der nächste Abruf versucht es wieder", refused: 22 },
    ]);
    expect(c.google.stand.anfragen.filter((a) => /\/messages\/\w/.test(a))).toHaveLength(10);
  });

  it("holt ein großes Postfach in Abschnitten: Die anderen kommen dazwischen dran, nichts fehlt, nichts kommt doppelt", async () => {
    await vorbereiten(4);
    await verbinden("bernd@firma.example", "alle");
    c.google.einliefern("bernd@firma.example", c.google.rawEmail(50));
    c.abschnittMs = 0;
    expect(Object.values(await abrufen())).toMatchObject([
      { neu: 1, fehler: null, unfertig: true },
      { neu: 1, fehler: null },
    ]);
    const [erste] = await c.t.sql`select letzter_fehler, abruf_unfertig, letzter_erfolg from quellen order by name`;
    expect(erste).toMatchObject({ letzter_fehler: null, abruf_unfertig: true, letzter_erfolg: expect.anything() });
    // Was währenddessen dazukommt, geht nicht verloren; die Liste liest Belegt nicht noch einmal
    c.google.einliefern(anna, c.google.rawEmail(9));
    c.google.stand.anfragen.length = 0;
    for (const _ of [1, 2, 3, 4]) await abrufen();
    expect(c.google.stand.anfragen.filter((a) => /\/messages\?/.test(a))).toEqual([]);
    expect(await anzahl("mails")).toBe(6);
    expect(Object.values(await abrufen())[0]).toMatchObject({ neu: 0, doppelt: 0, fehler: null });
    expect(await c.t.sql`select 1 from quellen where abruf_unfertig`).toHaveLength(0);
  });

  it("lädt Entwürfe und Mails ohne das gewählte Label nicht herunter", async () => {
    await einrichten();
    for (const n of [1, 2, 3]) c.google.einliefern(anna, c.google.rawEmail(n), ["DRAFT"]);
    await verbinden(anna, "alle");
    await verbinden("bernd@firma.example", ["gesendet"]);
    c.google.stand.anfragen.length = 0;
    await abrufen();
    c.google.einliefern(anna, c.google.rawEmail(4), ["DRAFT"]);
    c.google.einliefern("bernd@firma.example", c.google.rawEmail(5), ["INBOX"]);
    await abrufen();
    expect(geladen()).toBe(0);
    c.google.einliefern("bernd@firma.example", c.google.rawEmail(6), ["SENT"]);
    await abrufen();
    expect([geladen(), await anzahl("mails")]).toEqual([1, 1]);
  });

  it("vergleicht einmal am Tag die ganze Liste, falls der Verlauf etwas verschweigt", async () => {
    await vorbereiten(1);
    const spam = c.google.einliefern(anna, c.google.rawEmail(7), ["SPAM"]);
    await abrufen();
    // Aus dem Spam geholt, ohne dass der Verlauf es meldet
    c.google.postfaecher.get(anna)!.mails.get(spam)!.labels = new Set(["INBOX"]);
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 0 }]);
    await c.t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      await tx`update quellen set vollabgleich_am = now() - interval '25 hours'`;
    });
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 1, doppelt: 0, fehler: null }]);
  });

  it("nennt bei einem abgelehnten Zeitraum die Uhr des Servers", async () => {
    const { client_email: clientEmail, private_key: privateKey } = JSON.parse(testKeyFile());
    const ablehnen = async () =>
      Response.json(
        {
          error: "invalid_grant",
          error_description:
            "Invalid JWT: Token must be a short-lived token (60 minutes) and in a reasonable timeframe. Check your iat and exp values in the JWT claim.",
        },
        { status: 400 },
      );
    await expect(googleToken({ clientEmail, privateKey }, anna, "s", ablehnen)).rejects.toThrow(/Uhr des Servers/);
  });

  it("lädt die Warteschlange stückweise und macht beim nächsten Abruf mit dem Rest weiter", async () => {
    await vorbereiten(0);
    await abrufen();
    await c.t.sql`insert into quellen_gmail_mails (quelle_id, gmail_id, pruefen)
      select id, 'weg' || g, false from quellen, generate_series(1, 2100) g`;
    const offen = async () =>
      (await c.t.sql`select count(*)::int as n from quellen_gmail_mails where not geholt`)[0]!.n;
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 0, fehler: null, unfertig: true }]);
    expect(await offen()).toBe(100);
    expect(Object.values(await abrufen())[0]!.unfertig).toBeUndefined();
    expect(await offen()).toBe(0);
  });

  const antwortet = (f: () => Response) => {
    const { abfragen } = c.google;
    c.google.abfragen = async (url, init) => (/\/messages\/\w/.test(url) ? f() : abfragen(url, init));
  };
  const abgelehnt = () => Response.json({ error: { errors: [{ reason: "failedPrecondition" }] } }, { status: 400 });

  it("gilt nach einem Fehler nicht als unfertig, auch wenn noch viele warten", async () => {
    await vorbereiten(0);
    await abrufen();
    await c.t.sql`insert into quellen_gmail_mails (quelle_id, gmail_id, pruefen)
      select id, 'weg' || g, false from quellen, generate_series(1, 2100) g`;
    antwortet(abgelehnt);
    const [r] = Object.values(await abrufen());
    expect(r).toMatchObject({ fehler: expect.stringMatching(/keine Mails heraus/) });
    expect(r!.unfertig).toBeUndefined();
    expect((await zeile()).abruf_unfertig).toBe(false);
  });

  it("meldet zehn dauerhaft abgelehnte Mails nur beim ersten Mal als Fehler", async () => {
    const ids = await vorbereiten(12);
    for (const id of ids) c.google.stand.kaputt.add(id);
    expect(Object.values(await abrufen())[0]!.fehler).toMatch(/keine Mails heraus/);
    expect(Object.values(await abrufen())).toMatchObject([{ fehler: null, refused: 12 }]);
  });

  it("schiebt Netz- und Serverfehler nicht auf Google und einzelne Mails: Kommt nichts an, ist der Abruf ein Fehler", async () => {
    await vorbereiten(2);
    const { abfragen } = c.google;
    for (const f of [
      () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
      () => Response.json({ error: { errors: [{ reason: "backendError" }] } }, { status: 500 }),
    ])
      for (const _ of [1, 2]) {
        antwortet(f);
        const [r] = Object.values(await abrufen());
        expect(r!.fehler).toBeTruthy();
        expect(r!.fehler).not.toMatch(/Google gibt/);
        expect((await zeile()).letzter_erfolg).toBeNull();
        c.google.abfragen = abfragen;
      }
    expect(Object.values(await abrufen())).toMatchObject([{ neu: 2, fehler: null }]);
  });

  it("nennt eine Mail, bei der auch der zehnte Versuch am Server scheitert, für sich statt als Fehler des Abrufs", async () => {
    await vorbereiten(1);
    antwortet(() => Response.json({ error: { errors: [{ reason: "backendError" }] } }, { status: 500 }));
    const laeufe = [];
    for (const _ of Array.from({ length: 11 })) laeufe.push(Object.values(await abrufen())[0]!.fehler !== null);
    expect(laeufe).toEqual([...Array(10).fill(true), false]);
    expect(Object.values(await abrufen())).toMatchObject([{ fehler: null, refused: 1 }]);
  });
});
