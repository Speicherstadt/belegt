import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl as testDatabaseUrl } from "../test-db.ts";
import { openWithUrl } from "./open-with.ts";

const OPEN_WITH = { name: "Office im Browser", url: "https://office.example/oeffnen?datei={url}&name={name}" };

describe("Adresse für „Öffnen mit …“", () => {
  it("setzt Link und Dateinamen kodiert ein, auch mehrfach", () => {
    expect(
      openWithUrl("https://o.example/?a={url}&b={url}&n={name}", {
        url: "http://belegt/api/freigabe/x?y=1",
        name: "Angebot & Vertrag.docx",
      }),
    ).toBe(
      "https://o.example/?a=http%3A%2F%2Fbelegt%2Fapi%2Ffreigabe%2Fx%3Fy%3D1&b=http%3A%2F%2Fbelegt%2Fapi%2Ffreigabe%2Fx%3Fy%3D1&n=Angebot%20%26%20Vertrag.docx",
    );
  });
});

describe.skipIf(!testDatabaseUrl)("Öffnen mit einer anderen App gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  let auditor: string;
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const requestAs =
    (cookie: string) =>
    (path: string, init: RequestInit = {}) =>
      t.anfrage(path, init, cookie);
  const upload = async (content: string, name: string) => {
    const f = new FormData();
    f.append("datei", new File([content], name));
    return (await (await requestAs(owner)("/api/dokumente", { method: "POST", body: f })).json()) as { id: string };
  };
  const invite = async (body: object, email: string) => {
    const { pfad: path } = await (await requestAs(owner)("/api/einladungen", json(body))).json();
    return (await t.registrieren(email, "ein-langes-passwort", { "x-belegt-einladung": path.split("/").pop() })).cookie;
  };
  /** Den Link auf die Datei aus der Adresse der App */
  const linkPath = (url: string) => new URL(new URL(url).searchParams.get("datei")!).pathname;

  beforeAll(async () => {
    t = await testApp({ oeffnenMit: OPEN_WITH });
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await invite({ rolle: "steuerberatung" }, "kanzlei@example.org");
    auditor = await invite({ rolle: "pruefer", zeitraum: { von: "2000-01-01", bis: "2100-12-31" } }, "p@example.org");
  });
  afterAll(() => t?.aufraeumen());

  it("nennt die App in /api/status und gibt ihr einen Link, über den sie das Original ohne Anmeldung holt", async () => {
    expect(await (await t.anfrage("/api/status")).json()).toMatchObject({ oeffnenMit: { name: "Office im Browser" } });
    const d = await upload("Vertragstext", "Vertrag Müller.docx");
    const res = await requestAs(owner)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" });
    expect(res.status).toBe(201);
    const { url, gueltigBis: expiresAt } = await res.json();
    expect(url).toMatch(/^https:\/\/office\.example\/oeffnen\?datei=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Ffreigabe%2F/);
    expect(new URL(url).searchParams.get("name")).toBe("Vertrag Müller.docx");
    expect(new Date(expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);

    const file = await t.anfrage(linkPath(url));
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("Vertragstext");
    expect(file.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(file.headers.get("access-control-allow-origin")).toBe("https://office.example");
    expect(file.headers.get("cache-control")).toBe("no-store");
    // Der Link gilt nur für dieses Dokument, nicht für andere Schnittstellen
    const token = linkPath(url).split("/").pop()!;
    expect(
      (await t.anfrage(`/api/dokumente/${d.id}/datei`, { headers: { authorization: `Bearer ${token}` } })).status,
    ).toBe(401);
    // Wer den Link anlegte, steht im Audit-Log, der Link selbst nicht
    const log = await t.sql`select actor, new_value::text as daten from audit_log where table_name = 'freigaben'`;
    expect(log).toHaveLength(1);
    expect(log[0]!.actor).toBe("nutzer:anna@example.org");
    expect(log[0]!.daten).not.toContain(token);
  });

  it("lehnt abgelaufene, falsche und verlängerte Links ab", async () => {
    const d = await upload("x", "a.odt");
    const { url } = await (await requestAs(owner)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" })).json();
    expect((await t.anfrage("/api/freigabe/falsch")).status).toBe(404);
    expect((await t.anfrage(`/api/freigabe/${"A".repeat(43)}`)).status).toBe(404);
    await expect(t.sql`update freigaben set gueltig_bis = now() + interval '1 year'`).rejects.toThrow();
    // Zeit vorspulen: der Link läuft nach zehn Minuten ab
    const before = Date.now;
    Date.now = () => before() - 11 * 60_000;
    const expired = await (await requestAs(owner)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" })).json();
    Date.now = before;
    expect((await t.anfrage(linkPath(expired.url))).status).toBe(404);
    expect((await t.anfrage(linkPath(url))).status).toBe(200);
  });

  it("lässt die Steuerberatung eine Kopie öffnen, den Prüfer nicht, und nichts nach der Löschung", async () => {
    const d = await upload("frei", "notiz.docx");
    expect((await requestAs(taxAdvisor)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" })).status).toBe(201);
    expect((await requestAs(auditor)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" })).status).toBe(403);
    // Sonst bleibt die Steuerberatung beim Lesen
    expect(
      (
        await requestAs(taxAdvisor)(
          `/api/dokumente/${d.id}/einordnung`,
          json({ art: "frei", entstanden: "2026-01-02" }),
        )
      ).status,
    ).toBe(403);

    const { url } = await (await requestAs(owner)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" })).json();
    await requestAs(owner)(`/api/dokumente/${d.id}/einordnung`, json({ art: "frei", entstanden: "2026-01-02" }));
    expect((await requestAs(owner)(`/api/dokumente/${d.id}/loeschung`, { method: "POST" })).status).toBe(201);
    expect((await t.anfrage(linkPath(url))).status).toBe(410);
    expect((await requestAs(owner)(`/api/dokumente/${d.id}/freigabe`, { method: "POST" })).status).toBe(410);
  });

  it("gibt es ohne Einstellung nicht", async () => {
    const withoutApp = await testApp();
    try {
      const cookie = (await withoutApp.registrieren("b@example.org")).cookie;
      const f = new FormData();
      f.append("datei", new File(["x"], "x.docx"));
      const d = await (await withoutApp.anfrage("/api/dokumente", { method: "POST", body: f }, cookie)).json();
      expect((await withoutApp.anfrage(`/api/dokumente/${d.id}/freigabe`, { method: "POST" }, cookie)).status).toBe(
        404,
      );
      expect((await (await withoutApp.anfrage("/api/status")).json()).oeffnenMit).toBeNull();
    } finally {
      await withoutApp.aufraeumen();
    }
  });
});
