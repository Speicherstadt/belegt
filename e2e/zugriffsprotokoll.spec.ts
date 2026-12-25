import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { begrenzt } from "./begrenzt.ts";

async function axeHellUndDunkel(page: Page, was: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations, `${was}, ${colorScheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** Nichts ragt seitlich heraus */
const passt = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

// Der Server ist für alle Tests derselbe: hinterher wieder aus
test.afterEach(async ({ page }) => {
  await page.request.put("/api/zugriffsprotokoll", { data: { an: false, tage: 30 } });
});

test("Zugriffe protokollieren: einschalten, am Dokument und in der Liste sehen, ausschalten", async ({
  page,
  browser,
}, info) => {
  const email = `leserin-${info.project.name}@example.org`;
  const name = `vertrag-${info.project.name}.pdf`;
  const { id } = await (
    await page.request.post("/api/dokumente", {
      multipart: { datei: { name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) } },
    })
  ).json();

  await page.goto("/zugaenge");
  const bereich = page.getByRole("region", { name: "Zugriffsprotokoll" });
  await expect(bereich.getByRole("status")).toHaveText("Ausgeschaltet. Belegt hält keine Zugriffe fest.");
  await expect(bereich).toContainText("Betriebsrat");
  await expect(bereich.getByLabel("Aufbewahrung in Tagen")).toHaveValue("30");
  await axeHellUndDunkel(page, "ausgeschaltet");
  await bereich.getByLabel("Aufbewahrung in Tagen").fill("14");
  await bereich.getByRole("button", { name: "Einschalten" }).click();
  await expect(bereich.getByRole("status")).toHaveText("Eingeschaltet. Belegt löscht jeden Eintrag nach 14 Tagen.");
  await axeHellUndDunkel(page, "eingeschaltet");

  const einladung = await page.request.post("/api/einladungen", { data: { rolle: "steuerberatung" } });
  const { pfad } = await einladung.json();
  const fremd = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const leserin = await fremd.newPage();
  try {
    await leserin.goto(pfad);
    await leserin.getByLabel("E-Mail-Adresse").fill(email);
    await leserin.getByLabel("Passwort").fill("ein-langes-leserin-passwort");
    await begrenzt(leserin, "/api/auth/sign-up/email", () =>
      leserin.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    // Der Hinweis steht schon auf der Startseite, vor dem ersten Dokument
    await expect(leserin.getByText("Belegt protokolliert, welche Dokumente du öffnest")).toBeVisible();
    expect(await passt(leserin)).toBe(true);
    await axeHellUndDunkel(leserin, "Hinweis");
    await leserin.goto(`/dokumente/${id}?reiter=verlauf`);
    await expect(leserin.getByRole("heading", { name: "Verlauf" })).toBeVisible();
    await expect(leserin.getByRole("heading", { name: "Zugriffe" })).toHaveCount(0);
    const download = leserin.waitForEvent("download");
    await leserin
      .getByRole("link", { name: /Original/ })
      .first()
      .click();
    await download;
  } finally {
    await fremd.close();
  }

  // Am Dokument: Die Seite lädt vieles einzeln, es bleibt ein Öffnen und ein Download je Person
  await page.goto(`/dokumente/${id}?reiter=verlauf`);
  const zugriffe = page.getByRole("region", { name: "Zugriffe" });
  await expect(zugriffe.getByRole("listitem")).toHaveCount(3);
  await expect(zugriffe.getByRole("listitem").filter({ hasText: email })).toHaveText([
    /Original heruntergeladen/,
    /Geöffnet/,
  ]);
  await axeHellUndDunkel(page, "am Dokument");

  await page.goto("/zugriffe");
  await expect(page.getByRole("heading", { level: 1, name: "Zugriffe" })).toBeVisible();
  await page.getByLabel("Person oder Programm").selectOption({ label: email });
  const liste = page.getByRole("region", { name: "Zugriffe" });
  await expect(liste.getByRole("listitem")).toHaveCount(2);
  await expect(liste.getByRole("link", { name })).toHaveCount(2);
  expect(await passt(page)).toBe(true);
  await axeHellUndDunkel(page, "Liste");
  await page.getByLabel("Bis").fill("2001-12-31");
  await expect(page.getByText("Für diesen Filter gibt es keine Einträge.")).toBeVisible();
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(liste.getByRole("listitem").first()).toBeVisible();

  await page.goto("/zugaenge");
  await bereich.getByRole("button", { name: "Ausschalten" }).click();
  await expect(bereich.getByRole("status")).toHaveText("Ausgeschaltet. Belegt hält keine Zugriffe fest.");
});

test("Dokument öffnen bei gestörtem Protokoll: Die Seite nennt den Grund und versucht es erneut", async ({
  page,
}, info) => {
  const name = `gestoert-${info.project.name}.pdf`;
  const { id } = await (
    await page.request.post("/api/dokumente", {
      multipart: { datei: { name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) } },
    })
  ).json();
  // Die Antwort des Servers bei gestörtem Protokoll prüft server/access-log/access-log.test.ts
  await page.route(`**/api/dokumente/${id}`, (route) =>
    route.fulfill({ status: 503, json: { fehler: "nicht protokolliert", code: "not_logged" } }),
  );
  await page.goto(`/dokumente/${id}`);
  await expect(page.getByRole("heading", { name: "Dieses Dokument lässt sich gerade nicht öffnen." })).toBeVisible();
  await expect(page.getByText("Belegt konnte den Zugriff nicht protokollieren")).toBeVisible();
  await expect(page.getByText("Dieses Dokument gibt es nicht.")).toHaveCount(0);
  expect(await passt(page)).toBe(true);
  await axeHellUndDunkel(page, "gestörtes Protokoll");
  await page.unroute(`**/api/dokumente/${id}`);
  await page.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});
