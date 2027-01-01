import { randomUUID } from "node:crypto";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import { extractPendingContent } from "../content/content.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { registeredRoutes } from "../test-routes.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

/*
 * Jede registrierte Route mit jedem eingeschränkten Zugang (docs/zugaenge.md): Dokumente außerhalb seiner Sicht nennt
 * keine Antwort, und keine Anfrage ändert sie. Eine neue Route läuft von selbst mit. Braucht sie Angaben, antwortet sie
 * hier mit 400, und der Test schlägt fehl, bis in INPUT steht, womit er sie aufruft. routen.test.ts ordnet dieselben
 * Routen danach ein, was ein Mitarbeiter darf.
 */

/** Diese Routen laufen nicht mit, mit Grund */
const LEFT_OUT: Record<string, string> = {
  "GET /*": "Dateien der Oberfläche, keine Dokumente (server/http/static.test.ts)",
  "POST /teilen": "Weiterleitung der Oberfläche für das Teilen-Menü am Handy",
  "GET /api/auth/*": "Better Auth, kennt keine Dokumente (server/auth.test.ts)",
  "POST /api/auth/*": "Better Auth; Abmelden beendete die Sitzung dieses Tests",
};

/** Ohne Anmeldung erreichbar: Status, Beschreibung der Schnittstelle und Links, bei denen der Link die Berechtigung ist */
const PUBLIC = [
  "GET /healthz",
  "GET /api/openapi.json",
  "GET /api/status",
  "GET /api/einladung/:token",
  "POST /api/passwort/:token",
  "GET /api/freigabe/:token",
  "GET /api/geteilt/:token",
];

/**
 * Namen, die ein Mitarbeiter auch ohne ein sichtbares Dokument sieht: Dokumenttypen und Korrespondenten, wenn sein
 * Sichtbereich für diese Art nichts wählt (docs/zugaenge.md#mitarbeiter)
 */
const LISTED_NAMES: Record<string, RegExp> = {
  "GET /api/dokumenttypen": /verborgen-typ/g,
  "GET /api/korrespondenten": /verborgen-korrespondent/g,
};

type Sample = { query?: string; json?: unknown; form?: () => FormData };

describe.skipIf(!testDatenbankUrl)("Routen und Sicht", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  /** Außerhalb jeder Sicht: ein PDF, eine Mail und ihr Anhang */
  const hidden = { pdf: "", mail: "", attachment: "" };
  let pdf: Uint8Array;
  let openTag: string;
  let listIds: Record<string, string>;
  const cookies: Record<string, string> = {};

  const jsonInit = (body: unknown, method = "POST"): RequestInit => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const send = async (path: string, body: unknown) => {
    const res = await t.anfrage(path, jsonInit(body), owner);
    expect(res.status, `${path}: ${await res.clone().text()}`).toBeLessThan(300);
    return res.json();
  };
  const formWith = (bytes: Uint8Array | string, name: string) => {
    const form = new FormData();
    form.append("datei", new File([bytes as BlobPart], name));
    return form;
  };
  const upload = async (path: string, bytes: Uint8Array | string, name: string) =>
    (await t.anfrage(path, { method: "POST", body: formWith(bytes, name) }, owner)).json();
  const page = async (text: string) => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText(text);
    return doc.save();
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    listIds = {
      tags: (await send("/api/tags", { name: "verborgen-tag" })).id,
      dokumenttypen: (await send("/api/dokumenttypen", { name: "verborgen-typ" })).id,
      korrespondenten: (await send("/api/korrespondenten", { name: "verborgen-korrespondent" })).id,
      felder: (await send("/api/felder", { name: "Projektnummer", typ: "text" })).id,
    };
    openTag = (await send("/api/tags", { name: "Offen" })).id;
    pdf = await page("verborgen Inhalt");
    hidden.pdf = (await upload("/api/dokumente", pdf, "verborgen.pdf")).id;
    const mail = [
      "Message-ID: <verborgen@example.org>",
      "From: verborgen@example.org",
      "To: chef@example.org",
      "Subject: verborgen Betreff",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "",
      "verborgen Text",
      "--b",
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="verborgen-anhang.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(await page("verborgen Anhang")).toString("base64"),
      "--b--",
      "",
    ].join("\r\n");
    hidden.mail = (await upload("/api/mails", mail, "verborgen.eml")).neu[0];
    const view = await (await t.anfrage(`/api/dokumente/${hidden.mail}/mail`, {}, owner)).json();
    hidden.attachment = view.anhaenge[0].dokumentId;
    for (const id of Object.values(hidden)) {
      const path = `/api/dokumente/${id}`;
      await send(`${path}/einordnung`, { art: "beleg", entstanden: "2019-02-02", titel: "verborgen Titel" });
      await send(`${path}/ordnung`, {
        tagsHinzu: [listIds.tags],
        dokumenttyp: listIds.dokumenttypen,
        korrespondent: listIds.korrespondenten,
        felder: [{ feldId: listIds.felder, wert: "verborgen-wert" }],
      });
      await send(`${path}/notizen`, { text: "verborgen Notiz" });
    }
    const open = (await upload("/api/dokumente", "ein offenes Dokument", "offen.txt")).id;
    await send(`/api/dokumente/${open}/einordnung`, { art: "beleg", entstanden: "2024-02-02" });
    await send(`/api/dokumente/${open}/ordnung`, { tagsHinzu: [openTag] });
    await extractPendingContent(t);

    const employee = (name: string, recht: "lesen" | "bearbeiten", sichtbereich: Partial<Scope>) =>
      zugangAnlegen(t, owner, `${name}@example.org`, { rolle: "mitarbeiter", recht, sichtbereich });
    Object.assign(cookies, {
      "ohne Anmeldung": "",
      "Mitarbeiter mit Tag, lesen": await employee("tag-lesen", "lesen", { tags: [openTag] }),
      "Mitarbeiter mit Tag, bearbeiten": await employee("tag-bearbeiten", "bearbeiten", { tags: [openTag] }),
      "Mitarbeiter ohne einen Tag": await employee("ohne-tag", "bearbeiten", { ohneTags: [listIds.tags!] }),
      "Mitarbeiter mit eigenen Mails": await employee("eigene", "bearbeiten", {
        mailadressen: ["eigene@example.org"],
        nurEigeneMails: true,
      }),
      Prüfer: await zugangAnlegen(t, owner, "pruefer@example.org", {
        rolle: "pruefer",
        zeitraum: { von: "2024-01-01", bis: "2024-12-31" },
      }),
    });
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  /** Womit der Test eine Route aufruft, die Angaben braucht; id ist das Dokument außerhalb der Sicht */
  const INPUT: Record<string, (id: string) => Sample> = {
    "GET /api/dokumente": () => ({ query: "q=verborgen" }),
    "GET /api/dokumente/zip": (id) => ({ query: `ids=${id}` }),
    "GET /api/dokumente/:id/suche": () => ({ query: "q=verborgen" }),
    "GET /api/export": () => ({ query: "von=2015-01-01&bis=2024-12-31" }),
    "GET /api/fristen/vorschau": () => ({ query: "art=beleg&entstanden=2024-01-01" }),
    "POST /api/dokumente": () => ({ form: () => formWith(pdf, "noch-einmal.pdf") }),
    "POST /api/dokumente/sammeln": (id) => ({ json: { ids: [id], tagsHinzu: [openTag] } }),
    "POST /api/mails/vorhanden": () => ({ json: { messageIds: ["<verborgen@example.org>"] } }),
    "POST /api/dokumente/zusammenfuegen": (id) => ({ json: { ids: [id, hidden.pdf] } }),
    "POST /api/dokumente/:id/einordnung": () => ({ json: { art: "frei", entstanden: "2024-03-03", titel: "Neu" } }),
    "POST /api/dokumente/:id/ordnung": () => ({ json: { tagsHinzu: [openTag] } }),
    "POST /api/dokumente/:id/notizen": () => ({ json: { text: "Neu" } }),
    "POST /api/dokumente/:id/seiten": () => ({
      json: { operation: "drehen", drehungen: [{ seite: 1, grad: 90 }] },
    }),
    "POST /api/dokumente/:id/links": () => ({ json: { tage: 7 } }),
    "POST /api/ansichten": () => ({ json: { name: "Meine Ansicht", parameter: { q: "Suche" } } }),
    "POST /api/ansichten/reihenfolge": () => ({ json: { ids: [randomUUID()] } }),
    "PATCH /api/ansichten/:id": () => ({ json: { name: "Neu" } }),
    "PUT /api/start/kacheln": () => ({ json: { ansichten: [] } }),
    "POST /api/konto/qr": () => ({ json: { text: "otpauth://totp/Belegt?secret=ABC" } }),
    "POST /api/passwort/:token": () => ({ json: { passwort: "ein-langes-passwort" } }),
  };

  /** Was außerhalb der Sicht liegt, damit auffällt, wenn eine Anfrage daran etwas ändert */
  const contents = async () => {
    const ids = Object.values(hidden);
    const tables = ["einordnungen", "notizen", "dokument_tags", "feldwerte", "loeschungen", "freigaben"];
    const counts = tables.map(async (table) => {
      const [row] = await t.sql`select count(*)::int as n from ${t.sql(table)} where dokument_id = any(${ids})`;
      return [table, row!.n];
    });
    return Object.fromEntries(await Promise.all(counts));
  };

  /** Der Inhalt einer Antwort als Text, ein ZIP ausgepackt */
  async function bodyText(res: Response): Promise<string> {
    const bytes = new Uint8Array(await res.arrayBuffer());
    const decode = (b: Uint8Array) => Buffer.from(b).toString("latin1");
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return decode(bytes);
    return Object.entries(unzipSync(bytes))
      .map(([name, content]) => `${name}\n${decode(content)}`)
      .join("\n");
  }

  async function call(route: string, id: string, cookie: string) {
    const [method, pattern] = route.split(" ") as [string, string];
    const { query, json, form } = INPUT[route]?.(id) ?? {};
    const list = /^\/api\/(\w+)\/:id/.exec(pattern)?.[1] ?? "";
    const path = pattern
      .replace(":id", pattern.startsWith("/api/dokumente/") ? id : (listIds[list] ?? randomUUID()))
      .replace(":nr", "1")
      .replace(/:schalter\{[^}]+\}/, "aktivieren")
      .replace(/:[a-z]+/g, () => randomUUID());
    const init = method === "GET" ? {} : form ? { method, body: form() } : jsonInit(json ?? {}, method);
    const res = await t.anfrage(query ? `${path}?${query}` : path, init, cookie);
    return { status: res.status, text: await bodyText(res) };
  }

  /** Was an der Antwort nicht stimmt, sonst null */
  function problem(route: string, role: string, { status, text }: Awaited<ReturnType<typeof call>>): string | null {
    const names = role.startsWith("Mitarbeiter") ? LISTED_NAMES[route] : undefined;
    const rest = names ? text.replace(names, "") : text;
    if (/verborgen/i.test(rest) || Object.values(hidden).some((id) => rest.includes(id))) return "nennt das Dokument";
    if (role === "ohne Anmeldung") return PUBLIC.includes(route) || status === 401 ? null : "verlangt keine Anmeldung";
    if (route.includes("/dokumente/:id")) return status === 403 || status === 404 ? null : "kennt das Dokument";
    return status === 400 || status >= 500 ? "braucht Angaben in INPUT" : null;
  }

  const routes = registeredRoutes().filter((route) => !(route in LEFT_OUT));

  it("nennt nur Routen, die es gibt", () => {
    const named = [...Object.keys(LEFT_OUT), ...PUBLIC, ...Object.keys(INPUT), ...Object.keys(LISTED_NAMES)];
    expect(named.filter((route) => !registeredRoutes().includes(route))).toEqual([]);
  });

  it("zeigt dem Inhaber die Dokumente, die den anderen verborgen sind", async () => {
    for (const id of Object.values(hidden))
      for (const route of ["GET /api/dokumente/:id", "GET /api/dokumente/:id/notizen", "GET /api/dokumente/zip"])
        expect((await call(route, id, owner)).text, route).toMatch(/verborgen/);
    expect((await call("GET /api/dokumente", hidden.pdf, owner)).text).toContain(hidden.pdf);
    expect((await call("POST /api/mails/vorhanden", hidden.mail, owner)).text).toContain(hidden.mail);
  });

  it.each([
    "ohne Anmeldung",
    "Mitarbeiter mit Tag, lesen",
    "Mitarbeiter mit Tag, bearbeiten",
    "Mitarbeiter ohne einen Tag",
    "Mitarbeiter mit eigenen Mails",
    "Prüfer",
  ])("%s: keine Route nennt oder ändert ein Dokument außerhalb der Sicht", async (role) => {
    const before = await contents();
    const problems: string[] = [];
    for (const route of routes) {
      const ids = /\/dokumente\/|\/api\/dokumente$/.test(route) ? Object.values(hidden) : [hidden.pdf];
      for (const id of ids) {
        const answer = await call(route, id, cookies[role]!);
        const found = problem(route, role, answer);
        if (found) problems.push(`${route}: ${answer.status}, ${found}`);
      }
    }
    expect([...new Set(problems)]).toEqual([]);
    expect(await contents()).toEqual(before);
  });
});
