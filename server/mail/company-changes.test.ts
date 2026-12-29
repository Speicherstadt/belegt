import { describe, expect, it } from "vitest";
import { testDatenbankUrl } from "../test-db.ts";
import { syncCompanyMailboxes } from "./company-mailboxes.ts";
import { pollAllMailboxes } from "./polling.ts";
import { companyTest } from "./test-company.ts";

/* Was sich am Firmenzugang nach dem Einrichten ändert: Mandant, Geheimnis, Postfächer, Entfernen */
describe.skipIf(!testDatenbankUrl)("Firmenzugang ändern und entfernen", () => {
  const c = companyTest();
  const { senden, einrichten, laden, verbinden, abgleichen, abrufen, anzahl } = c;

  it("bindet jeden Ordner für Gesendetes an, wenn das Postfach mehrere hat", async () => {
    c.ms.postfach("anna@firma.example", { gesendet: "Sent Messages" });
    await einrichten();
    c.ms.einliefern("anna@firma.example", c.ms.rawEmail(1), "Gesendete Elemente");
    c.ms.einliefern("anna@firma.example", c.ms.rawEmail(2), "Sent Messages");
    expect(await (await verbinden("anna@firma.example", ["gesendet"])).json()).toEqual({
      ordner: ["Gesendete Elemente", "Sent Messages"],
    });
    await abrufen();
    expect(await anzahl("mails")).toBe(2);
    expect((await c.t.sql`select name from quellen order by name`).map((q) => q.name)).toEqual([
      "anna@firma.example (Gesendet, Gesendete Elemente)",
      "anna@firma.example (Gesendet, Sent Messages)",
    ]);
  });

  it("nimmt die Mandanten-ID in jeder Schreibweise und nennt beim Wechsel die eingetragene", async () => {
    const id = "ABCDEF01-2222-4333-8444-555555555555";
    expect((await einrichten({ mandant: ` ${id} ` })).status).toBe(200);
    await verbinden("anna@firma.example", ["posteingang"]);
    expect((await einrichten({ mandant: id.toLowerCase() })).status).toBe(200);
    const wechsel = await einrichten();
    expect(wechsel.status).toBe(409);
    expect((await wechsel.json()).fehler).toContain(`„${id.toLowerCase()}“`);
  });

  /** Bindet Annas Posteingang an, mit einer protokollierten Aktion: Entfernen geht dann nicht mehr, nur Deaktivieren */
  const mitProtokoll = async () => {
    await einrichten();
    c.ms.einliefern("anna@firma.example", c.ms.rawEmail(1));
    await verbinden("anna@firma.example", ["posteingang"]);
    const id = (await c.t.sql`select id from quellen`)[0]!.id as string;
    await senden("POST", `/api/quellen/${id}/aktion`, { aktion: "gelesen" });
    await abrufen();
    expect((await senden("DELETE", `/api/quellen/${id}`)).status).toBe(409);
    return id;
  };

  it("entfernt den Zugang samt Geheimnis, wenn seine Postfächer deaktiviert sind; Quelle und Protokoll bleiben", async () => {
    const id = await mitProtokoll();
    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(409);
    expect((await senden("POST", `/api/quellen/${id}/deaktivieren`)).status).toBe(200);
    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(204);
    expect(await laden()).toEqual({ zugang: null, postfaecher: [] });
    expect((await c.t.sql`select count(*)::int as n from postfach_aktionen`)[0]!.n).toBe(1);
    expect(await c.t.sql`select aktiv, ciphertext, firmenpostfach_id from quellen`).toMatchObject([
      { aktiv: false, ciphertext: null, firmenpostfach_id: null },
    ]);
    // Ohne Zugang lässt sich die Quelle weder einschalten noch abrufen
    const an = await senden("POST", `/api/quellen/${id}/aktivieren`);
    expect([an.status, (await an.json()).fehler]).toEqual([409, expect.stringContaining("Firmenzugang")]);
    const abruf = await senden("POST", `/api/quellen/${id}/abrufen`);
    expect([abruf.status, (await abruf.json()).fehler]).toEqual([409, expect.stringContaining("Firmenzugang")]);
  });

  it("wechselt den Mandanten, wenn die Postfächer des bisherigen deaktiviert sind", async () => {
    const id = await mitProtokoll();
    expect((await einrichten({ mandant: "andere.example" })).status).toBe(409);
    await senden("POST", `/api/quellen/${id}/deaktivieren`);
    expect((await einrichten({ mandant: "andere.example" })).status).toBe(200);
    const stand = await laden();
    expect(stand.zugang!.mandant).toBe("andere.example");
    expect(stand.postfaecher.every((p) => p.ordner.length === 0)).toBe(true);
    expect(await anzahl("quellen")).toBe(1);
  });

  it.each(["verschwindet", "deaktiviert wird", "deaktiviert und der Zugang entfernt wird"])(
    "beendet den laufenden Abruf bald, wenn das Postfach %s",
    async (art) => {
      await einrichten();
      for (const n of [1, 2, 3]) c.ms.einliefern("bernd@firma.example", c.ms.rawEmail(n));
      await verbinden("bernd@firma.example", ["posteingang"]);
      const [q] = await c.t.sql`select id from quellen`;
      await pollAllMailboxes(
        c.t,
        c.t.schluessel,
        async (z) => {
          const p = await c.ms.oeffnen(z);
          return {
            ...p,
            async *messagesAfter(seit: number) {
              for await (const m of p.messagesAfter(seit)) {
                yield m;
                if (m.uid !== 1) continue;
                if (art === "verschwindet") {
                  c.ms.stand.users = [c.ms.stand.users[0]!];
                  await abgleichen();
                } else {
                  await senden("POST", `/api/quellen/${q!.id}/deaktivieren`);
                  if (art !== "deaktiviert wird")
                    expect((await senden("DELETE", "/api/firmenzugang")).status).toBe(204);
                }
              }
            },
          };
        },
        { fetchRequest: c.ms.abfragen },
      );
      expect(await anzahl("mails")).toBe(1);
      expect((await c.t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toBe(
        art === "verschwindet" ? "Das Postfach gibt es bei Microsoft 365 nicht mehr" : null,
      );
    },
  );

  it("ruft ein Postfach nicht mehr ab, das in derselben Runde vorher deaktiviert wurde", async () => {
    await einrichten();
    for (const wer of ["anna", "bernd"]) {
      c.ms.einliefern(`${wer}@firma.example`, c.ms.rawEmail(1, wer));
      await verbinden(`${wer}@firma.example`, ["posteingang"]);
    }
    const geoeffnet: string[] = [];
    await pollAllMailboxes(
      c.t,
      c.t.schluessel,
      async (z) => {
        geoeffnet.push(z.username);
        for (const q of await c.t.sql`select id from quellen where benutzer <> ${z.username}`)
          await senden("POST", `/api/quellen/${q.id}/deaktivieren`);
        return c.ms.oeffnen(z);
      },
      { fetchRequest: c.ms.abfragen },
    );
    expect(geoeffnet).toHaveLength(1);
    expect(await anzahl("mails")).toBe(1);
  });

  it("nennt einen Ordner aus einem entfernten Zugang und den neu angebundenen verschieden", async () => {
    const id = await mitProtokoll();
    await senden("POST", `/api/quellen/${id}/deaktivieren`);
    expect((await laden()).postfaecher[0]).toMatchObject({ ordner: ["INBOX"], deaktiviert: ["INBOX"] });
    await senden("DELETE", "/api/firmenzugang");
    const ordner = await senden("GET", `/api/quellen/${id}/ordner`);
    expect([ordner.status, (await ordner.json()).fehler]).toEqual([502, expect.stringContaining("Firmenzugang")]);
    await einrichten();
    await verbinden("anna@firma.example", ["posteingang"]);
    expect((await c.t.sql`select name from quellen order by erstellt_am`).map((q) => q.name)).toEqual([
      "anna@firma.example (Posteingang)",
      "anna@firma.example (Posteingang) 2",
    ]);
  });

  it("bindet eine neu vergebene Adresse nach dem Abgleich eigens an", async () => {
    await einrichten();
    await verbinden("bernd@firma.example", ["posteingang"]);
    c.ms.stand.users[1] = { ...c.ms.stand.users[1]!, id: "id-nachfolge", displayName: "Nachfolge" };
    await abgleichen();
    const neu = (await laden()).postfaecher.find((p) => p.name === "Nachfolge")!;
    const res = await senden("POST", `/api/firmenpostfaecher/${neu.id}/verbinden`, { ordner: ["posteingang"] });
    expect(res.status).toBe(201);
    c.ms.einliefern("bernd@firma.example", c.ms.rawEmail(9));
    await abrufen();
    expect(await anzahl("mails")).toBe(1);
  });

  it("sagt verständlich, wenn sich das Geheimnis nicht entschlüsseln lässt, und nimmt es neu an", async () => {
    await einrichten();
    await verbinden("anna@firma.example", ["posteingang"]);
    await c.t.sql`update firmenzugaenge set ciphertext = ${Buffer.alloc(60, 7)}`;
    const satz = expect.stringContaining("Gib es unter „Firmenzugang ändern“ neu ein");
    const abgleich = await abgleichen();
    expect([abgleich.status, (await abgleich.json()).fehler]).toEqual([502, satz]);
    const anbinden = await verbinden("bernd@firma.example", ["posteingang"]);
    expect([anbinden.status, (await anbinden.json()).fehler]).toEqual([422, satz]);
    await abrufen();
    expect((await c.t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toEqual(satz);
    expect((await einrichten()).status).toBe(200);
    await abrufen();
    expect((await c.t.sql`select letzter_fehler from quellen`)[0]!.letzter_fehler).toBeNull();
  });

  it("lässt die Liste, wenn eine Folgeseite fehlt oder zu einem fremden Server führt; das Token geht nur an Graph", async () => {
    await einrichten();
    const echt = c.ms.abfragen;
    const hosts = new Set<string>();
    for (const folge of [
      "https://graph.microsoft.com.evil.example/x",
      "https://graph.microsoft.com@evil.example/x",
      "http://graph.microsoft.com/v1.0/users",
      "https://graph.microsoft.com/v1.0/fehlt",
    ]) {
      const r = await syncCompanyMailboxes(c.t.db, c.t.schluessel, "microsoft", "system:abgleich", {
        abfragen: async (url, init) => {
          hosts.add(new URL(url).origin);
          if (url.endsWith("/fehlt")) return Response.json({ error: { code: "serviceNotAvailable" } }, { status: 503 });
          if (!url.startsWith("https://graph.microsoft.com/")) return echt(url, init);
          return Response.json({
            value: [{ id: "id-anna", displayName: "Anna", mail: "anna@firma.example" }],
            "@odata.nextLink": folge,
          });
        },
      });
      expect(r!.fehler).toEqual(expect.any(String));
      expect(r!.fehler).not.toMatch(/token-|geheimnis~/);
    }
    expect([...hosts].sort()).toEqual(["https://graph.microsoft.com", "https://login.microsoftonline.com"]);
    expect((await laden()).postfaecher.every((p) => !p.verschwundenAm)).toBe(true);
  });
});
