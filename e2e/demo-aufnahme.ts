import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { type APIResponse, expect, type Page } from "@playwright/test";
import { type Aufgenommen, type Aufnahme, DEMO_SEITEN, GRUPPEN, schluessel } from "../src/demo/aufnahme.ts";
import { STANDARD_BREITE, vorschauVon } from "../src/lib/vorschau.ts";

/*
 * Nimmt die Antworten des Servers für die Demo auf (docs/entwicklung.md, Demo): nach den Bildern (e2e/screenshots.ts),
 * mit denselben erfundenen Daten. Jede Seite, jeder Reiter und jedes Dokument wird einmal besucht; was die App dabei
 * abfragt, landet in demo/aufnahme.json, Dateien (PDF, Vorschaubilder, Seiten) in demo/dateien/. Die Listen der
 * Dokumente kommen je Gruppe ganz, die Demo filtert und blättert sie selbst (src/demo/antworten.ts).
 */

const ZIEL = "demo";

const SEITEN = [
  "/",
  "/eingang",
  "/archiv",
  "/ordnung",
  "/ordnung?bereich=tags",
  "/ordnung?bereich=typen",
  "/ordnung?bereich=felder",
  "/fristen",
  "/fristen?bereich=sperren",
  "/fristen?bereich=vorlagen",
  "/pruefung",
  "/quellen",
  "/quellen?bereich=scannen",
  "/quellen?bereich=umzug",
  "/quellen?bereich=schnittstelle",
  "/workflows",
  "/workflows?bereich=vorschlaege",
  "/verfahrensdoku?bereich=angaben",
  "/verfahrensdoku?bereich=dokument",
  "/zugaenge",
  "/konto",
  "/benachrichtigungen",
];
const DOKUMENT_REITER = ["einordnung", "notizen", "weiteres", "verlauf"];

const ENDUNG: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "text/plain": "txt",
  "message/rfc822": "eml",
  "application/xml": "xml",
  "text/xml": "xml",
  "text/html": "html",
};

/** Was Response (aus der Seite) und APIResponse (page.request) gemeinsam haben */
type Antwort = Pick<APIResponse, "url" | "status" | "headers" | "body">;

async function sichern(antworten: Aufnahme["antworten"], res: Antwort) {
  const url = new URL(res.url());
  if (!url.pathname.startsWith("/api/")) return;
  // Die Liste der Dokumente nimmt die Aufnahme je Gruppe ganz auf (unten)
  if (url.pathname === "/api/dokumente") return;
  const status = res.status();
  if (status >= 300 && status < 400) return;
  // Ohne Typ lässt sich die Antwort in der Demo nicht ausliefern
  const typ = (res.headers()["content-type"] ?? "").split(";")[0]!.trim();
  if (!typ) return;
  let body: Buffer;
  try {
    body = await res.body();
  } catch {
    return;
  }
  const key = schluessel(url.pathname, url.search);
  let eintrag: Aufgenommen;
  if (typ === "application/json") eintrag = { status, json: JSON.parse(body.toString("utf8") || "null") };
  else {
    const name = `${createHash("sha256").update(key).digest("hex").slice(0, 16)}.${ENDUNG[typ] ?? "bin"}`;
    await writeFile(`${ZIEL}/dateien/${name}`, body);
    eintrag = { status, typ, datei: name };
  }
  antworten[key] = eintrag;
}

/**
 * Die Seiten der Vorschau eines PDFs: Zahl und Größen, dann je Seite ein Bild in STANDARD_BREITE und ihr Text. In der Seite
 * lädt der Browser nur, was sichtbar wird, und in der Breite, die zum Bildschirm passt; die Demo zeigt jede Breite mit
 * diesem einen Bild (src/demo/antworten.ts).
 */
async function seitenAufnehmen(page: Page, id: string, merken: (res: Antwort) => void) {
  const dokument = await (await page.request.get(`/api/dokumente/${id}`)).json();
  const vorschau = vorschauVon(dokument);
  if (vorschau?.art !== "seiten") return;
  const fassung = vorschau.fassung === "original" ? "" : `fassung=${vorschau.fassung}`;
  // Fehlt ein Bild oder ein Text, scheitert die Aufnahme, statt eine Demo ohne Vorschau zu schreiben
  const holen = async (pfad: string) => {
    const res = await page.request.get(pfad);
    expect(res.ok(), pfad).toBe(true);
    merken(res);
    return res;
  };
  const info = await holen(`/api/dokumente/${id}/seiten${fassung && `?${fassung}`}`);
  const { anzahl } = (await info.json()) as { anzahl: number };
  for (let nr = 1; nr <= Math.min(anzahl, DEMO_SEITEN); nr++) {
    await holen(`/api/dokumente/${id}/seiten/${nr}?breite=${STANDARD_BREITE}${fassung && `&${fassung}`}`);
    await holen(`/api/dokumente/${id}/seiten/${nr}/text${fassung && `?${fassung}`}`);
    // Die Miniatur der zugeklappten Karte „Seiten“, die beim Besuch der Seite nicht lädt
    if (dokument.mimeType === "application/pdf") await holen(`/api/dokumente/${id}/seiten/${nr}`);
  }
}

/** Nach vorbereiten() und den Bildern: alles, was die Demo zeigt, mit dem Stand dieser Datenbank */
export async function demoAufnehmen(page: Page) {
  await rm(`${ZIEL}/dateien`, { recursive: true, force: true });
  await mkdir(`${ZIEL}/dateien`, { recursive: true });
  const antworten: Aufnahme["antworten"] = {};
  const offen = new Set<Promise<void>>();
  const merken = (res: Antwort) => {
    const p = sichern(antworten, res).finally(() => offen.delete(p));
    offen.add(p);
  };
  const ausSeite = (res: Antwort & { request(): { method(): string } }) => {
    if (res.request().method() === "GET") merken(res);
  };
  page.on("response", ausSeite);

  const besuchen = async (pfad: string) => {
    await page.goto(pfad);
    await expect(page.locator("h1").first()).toBeAttached();
    await page.waitForLoadState("networkidle");
  };
  for (const pfad of SEITEN) await besuchen(pfad);

  const listen: Aufnahme["listen"] = {};
  for (const gruppe of GRUPPEN) {
    const res = await page.request.get(`/api/dokumente?gruppe=${gruppe}&proSeite=200&sortierung=neu`);
    listen[gruppe] = await res.json();
  }
  for (const d of listen.alle ?? []) {
    for (const reiter of DOKUMENT_REITER) await besuchen(`/dokumente/${d.id}?reiter=${reiter}`);
    // Das Original zum Herunterladen, und für die Vorschau eines Bildes
    merken(await page.request.get(`/api/dokumente/${d.id}/datei`));
    merken(await page.request.get(`/api/dokumente/${d.id}/datei?ansicht=1`));
    await seitenAufnehmen(page, d.id, merken);
  }
  page.off("response", ausSeite);
  await Promise.all(offen);

  const aufnahme: Aufnahme = {
    stand: new Date().toISOString(),
    listen,
    antworten: Object.fromEntries(Object.entries(antworten).sort(([a], [b]) => a.localeCompare(b))),
  };
  await writeFile(`${ZIEL}/aufnahme.json`, `${JSON.stringify(aufnahme, null, 1)}\n`);
}
