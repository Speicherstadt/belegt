import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aufnehmen } from "../dokumente/dokumente.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { retryOriginalRemovals } from "./deletion.ts";

describe.skipIf(!testDatenbankUrl)("Löschlauf gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  const asUser =
    (cookie: string) =>
    (path: string, init: RequestInit = {}) =>
      t.anfrage(path, init, cookie);
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  async function createDocument(
    content: string,
    kind: string,
    documentDate: string,
    voluntaryUntil?: string,
  ): Promise<{ id: string; sha256: string }> {
    const form = new FormData();
    form.append("datei", new File([new TextEncoder().encode(content)], `${content}.pdf`));
    const d = await (await asUser(owner)("/api/dokumente", { method: "POST", body: form })).json();
    await asUser(owner)(
      `/api/dokumente/${d.id}/einordnung`,
      json({ art: kind, entstanden: documentDate, freiwilligBis: voluntaryUntil }),
    );
    return d;
  }

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const { pfad: invitationPath } = await (
      await asUser(owner)("/api/einladungen", json({ rolle: "steuerberatung" }))
    ).json();
    taxAdvisor = (
      await t.registrieren("kanzlei@example.org", "ein-langes-passwort", {
        "x-belegt-einladung": invitationPath.split("/").pop(),
      })
    ).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("löscht nach Fristende erst mit der Bestätigung einer zweiten Person; die Zeile bleibt als Nachweis", async () => {
    const d = await createDocument("beleg-2017", "beleg", "2017-05-10");
    const request = await asUser(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" });
    expect(request.status).toBe(201);
    const { id } = await request.json();
    expect(existsSync(t.speicher.pfad(d.sha256))).toBe(true);

    const selfConfirmation = await asUser(owner)(`/api/loeschungen/${id}/bestaetigen`, { method: "POST" });
    expect(selfConfirmation.status).toBe(409);
    expect((await selfConfirmation.json()).fehler).toMatch(/zweite Person/);

    const secondConfirmation = await asUser(taxAdvisor)(`/api/loeschungen/${id}/bestaetigen`, { method: "POST" });
    expect(secondConfirmation.status).toBe(200);
    expect(existsSync(t.speicher.pfad(d.sha256))).toBe(false);
    expect((await asUser(owner)(`/api/dokumente/${d.id}/datei`)).status).toBe(410);
    const evidence = await (await asUser(owner)(`/api/dokumente/${d.id}`)).json();
    expect(evidence).toMatchObject({ sha256: d.sha256, loeschung: { bestaetigtVon: "nutzer:kanzlei@example.org" } });

    const ids = async (group: string) =>
      (await (await asUser(owner)(`/api/dokumente?gruppe=${group}`)).json()).map((x: { id: string }) => x.id);
    expect(await ids("alle")).not.toContain(d.id);
    expect(await ids("geloescht")).toContain(d.id);
    await expect(t.sql`update loeschungen set bestaetigt_von = 'x' where id = ${id}`).rejects.toThrow(
      /festgeschrieben/,
    );
    const later = await asUser(owner)(
      `/api/dokumente/${d.id}/einordnung`,
      json({ art: "buecher", entstanden: "2017-05-10" }),
    );
    expect(later.status).toBe(409);
    expect(await later.json()).toEqual({ fehler: "Das Dokument ist gelöscht" });
  });

  it("lehnt die Löschung vor Fristende, unter einer Sperre und ohne Einordnung ab, auch direkt in der Datenbank", async () => {
    const withinRetention = await createDocument("beleg-2026", "beleg", "2026-03-01");
    const res = await asUser(owner)(`/api/dokumente/${withinRetention.id}/loeschung`, { method: "POST" });
    expect(res.status).toBe(409);
    expect((await res.json()).fehler).toMatch(/Frist läuft noch bis 2034-12-31/);
    await expect(
      t.sql`insert into loeschungen (dokument_id, beantragt_von) values (${withinRetention.id}, 'x')`,
    ).rejects.toThrow(/Frist läuft noch/);

    const held = await createDocument("beleg-2016", "beleg", "2016-02-02");
    const hold = await (
      await asUser(owner)("/api/sperren", json({ grund: "Prüfung", von: "2016-01-01", bis: "2016-12-31" }))
    ).json();
    expect((await asUser(owner)(`/api/dokumente/${held.id}/loeschung`, { method: "POST" })).status).toBe(409);
    await asUser(owner)(`/api/sperren/${hold.id}/aufheben`, { method: "POST" });
    expect((await asUser(owner)(`/api/dokumente/${held.id}/loeschung`, { method: "POST" })).status).toBe(201);

    const form = new FormData();
    form.append("datei", new File([new TextEncoder().encode("ohne")], "ohne.pdf"));
    const unclassified = await (await asUser(owner)("/api/dokumente", { method: "POST", body: form })).json();
    expect((await asUser(owner)(`/api/dokumente/${unclassified.id}/loeschung`, { method: "POST" })).status).toBe(409);
  });

  it("löscht frei Abgelegtes sofort, behält aber eine Datei, die ein anderes Dokument noch braucht", async () => {
    const first = await createDocument("gleicher-inhalt", "frei", "2026-01-01");
    // Über die Schnittstelle kommt dieselbe Datei nicht zweimal (server/dokumente/doppelt.ts); im Archiv kann es sie
    // trotzdem zweimal geben, etwa aus der Zeit davor oder abgeleitet. aufnehmen nimmt sie ohne diese Prüfung auf.
    const second = await aufnehmen(
      { db: t.db, speicher: t.speicher },
      { bytes: new TextEncoder().encode("gleicher-inhalt"), dateiname: "zweit.pdf", quelle: "upload", akteur: "test" },
    );
    await asUser(owner)(`/api/dokumente/${second.id}/einordnung`, json({ art: "beleg", entstanden: "2026-01-01" }));
    expect(second.sha256).toBe(first.sha256);
    const res = await asUser(owner)(`/api/dokumente/${first.id}/loeschung`, { method: "POST" });
    expect(res.status).toBe(201);
    expect((await res.json()).bestaetigtVon).toBe("nutzer:anna@example.org");
    expect(existsSync(t.speicher.pfad(first.sha256))).toBe(true);
    expect((await asUser(owner)(`/api/dokumente/${second.id}/datei`)).status).toBe(200);
  });

  it("lässt einen offenen Antrag zurückziehen, Prüfer dürfen nicht bestätigen", async () => {
    const d = await createDocument("beleg-2015", "beleg", "2015-03-03");
    const { id } = await (await asUser(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).json();
    expect((await asUser(taxAdvisor)(`/api/loeschungen/${id}`, { method: "DELETE" })).status).toBe(403);
    expect((await asUser(owner)(`/api/loeschungen/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await asUser(owner)(`/api/loeschungen/${id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("bestätigt die Löschung auch, wenn der Speicher die Datei noch nicht entfernen darf (S3 gesperrt)", async () => {
    const d = await createDocument("noch-gesperrt", "frei", "2026-01-01");
    const previous = t.speicher.entfernen;
    t.speicher.entfernen = async () => {
      throw new Error("S3 Löschen: 403 AccessDenied");
    };
    try {
      const res = await asUser(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" });
      expect(res.status).toBe(201);
      expect((await res.json()).bestaetigtAm).toBeTruthy();
      expect((await asUser(owner)(`/api/dokumente/${d.id}/datei`)).status).toBe(410);
    } finally {
      t.speicher.entfernen = previous;
    }
  });

  it("entfernt die Datei später, sobald der Speicher sie freigibt, außer es kam derselbe Inhalt neu dazu", async () => {
    // Was frühere Tests offen ließen, zählt hier nicht mit
    await retryOriginalRemovals(t.db, t.speicher);
    const previous = t.speicher.entfernen;
    t.speicher.entfernen = async () => {
      throw new Error("S3 Löschen: 403 AccessDenied");
    };
    const a = await createDocument("sperre-endet", "frei", "2026-01-01");
    const b = await createDocument("kommt-wieder", "frei", "2026-01-01");
    try {
      await asUser(owner)(`/api/dokumente/${a.id}/loeschung`, { method: "POST" });
      await asUser(owner)(`/api/dokumente/${b.id}/loeschung`, { method: "POST" });
      expect(await retryOriginalRemovals(t.db, t.speicher)).toEqual({
        removed: 0,
        error: "S3 Löschen: 403 AccessDenied",
      });
      expect(existsSync(t.speicher.pfad(a.sha256))).toBe(true);
    } finally {
      t.speicher.entfernen = previous;
    }
    // Die Sperre ist abgelaufen; derselbe Inhalt wie b liegt inzwischen als neues Dokument im Archiv
    await createDocument("kommt-wieder", "frei", "2026-01-01");
    expect(await retryOriginalRemovals(t.db, t.speicher)).toEqual({ removed: 1, error: null });
    expect(existsSync(t.speicher.pfad(a.sha256))).toBe(false);
    expect(existsSync(t.speicher.pfad(b.sha256))).toBe(true);
    // Erledigt ist erledigt: der nächste Lauf versucht nichts mehr
    expect(await retryOriginalRemovals(t.db, t.speicher)).toEqual({ removed: 0, error: null });
  });

  it("verlangt die zweite Person auch, wenn ein Pflichtdokument nachträglich als frei eingeordnet wird", async () => {
    const d = await createDocument("beleg-umgeordnet", "beleg", "2026-03-01");
    await asUser(owner)(`/api/dokumente/${d.id}/einordnung`, json({ art: "frei", entstanden: "2026-03-01" }));
    const request = await asUser(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" });
    expect(request.status).toBe(201);
    const { id, bestaetigtAm: confirmedAt } = await request.json();
    expect(confirmedAt).toBeNull();
    expect(existsSync(t.speicher.pfad(d.sha256))).toBe(true);
    const selfConfirmation = await asUser(owner)(`/api/loeschungen/${id}/bestaetigen`, { method: "POST" });
    expect(selfConfirmation.status).toBe(409);
    expect((await selfConfirmation.json()).fehler).toMatch(/zweite Person/);
    expect((await asUser(taxAdvisor)(`/api/loeschungen/${id}/bestaetigen`, { method: "POST" })).status).toBe(200);
  });

  it("lehnt in der Datenbank einen Antrag ab, der schon bestätigt eingefügt wird oder den Antragsteller wechselt", async () => {
    const d = await createDocument("beleg-2014", "beleg", "2014-03-01");
    await expect(
      t.sql`insert into loeschungen (dokument_id, beantragt_von, bestaetigt_von, bestaetigt_am)
            values (${d.id}, 'nutzer:a', 'nutzer:b', now())`,
    ).rejects.toThrow(/zweite Person/);
    const { id } = await (await asUser(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).json();
    await expect(t.sql`update loeschungen set beantragt_von = 'nutzer:b' where id = ${id}`).rejects.toThrow(/Antrag/);
    await expect(
      t.sql`update loeschungen set beantragt_am = now() - interval '1 day' where id = ${id}`,
    ).rejects.toThrow(/Antrag/);
  });

  it("hat nach allem eine intakte Kette", async () => {
    expect(await (await asUser(owner)("/api/pruefung")).json()).toMatchObject({ ok: true, befunde: [] });
  });
});
