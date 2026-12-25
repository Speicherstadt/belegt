import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const axe = (page: Page) => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();

/**
 * Zwei Dokumente im Eingang und ein Feld; geöffnet ist das obere aus der Liste. Als .bin, damit der Worker sie nicht
 * lesen muss und spätere Tests nicht auf ihn warten
 */
async function vorbereiten(page: Page, kennung: string, typ: string) {
  const namen = [`${kennung}-1.bin`, `${kennung}-2.bin`];
  await page.goto("/eingang");
  for (const name of namen) {
    await page
      .getByTestId("upload")
      .setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(name) });
    await expect(page.getByRole("link", { name })).toBeVisible();
  }
  const feld = await page.request.post("/api/felder", { data: { name: kennung, typ } });
  expect(feld.status()).toBe(201);
  await page.getByRole("link", { name: namen[1] }).click();
  await expect(page.getByRole("heading", { level: 1, name: namen[1] })).toBeAttached();
  const id = page.url().split("/dokumente/")[1]!.split("?")[0]!;
  const karte = page.getByRole("region", { name: "Tags und Felder" });
  /** Einträge zu Feldwerten im Audit-Log des Dokuments */
  const eintraege = async () => {
    const v = (await (await page.request.get(`/api/dokumente/${id}/verlauf`)).json()) as {
      ereignisse: { tabelle: string }[];
    };
    return v.ereignisse.filter((e) => e.tabelle === "feldwerte").length;
  };
  return { id, karte, eintraege, eingabe: karte.getByLabel(new RegExp(`^${kennung}`)), namen };
}

test("ein eigenes Feld speichert mit Enter und beim Verlassen, aber nur bei geändertem Wert", async ({
  page,
}, info) => {
  const { karte, eintraege, eingabe } = await vorbereiten(page, `Auto-${info.project.name}`, "betrag");
  await expect(karte.getByRole("button", { name: /speichern/i })).toHaveCount(0);
  await eingabe.fill("1.234,5");
  await eingabe.press("Enter");
  await expect(karte.getByRole("status").filter({ hasText: "Gespeichert" })).toBeVisible();
  await expect(eingabe).toBeFocused();
  await expect(eingabe).toHaveValue("1234,50");
  expect(await eintraege()).toBe(1);

  // Nur hineingehen, und derselbe Betrag anders geschrieben: keine neue Speicherung
  await eingabe.blur();
  await eingabe.fill("1.234,50");
  await eingabe.blur();
  await expect(eingabe).toHaveValue("1234,50");
  await page.waitForTimeout(300);
  expect(await eintraege()).toBe(1);

  await eingabe.fill("20");
  await eingabe.blur();
  await expect(karte.getByRole("status").filter({ hasText: "Gespeichert" })).toBeVisible();
  await expect.poll(eintraege).toBeGreaterThan(1);
  await page.reload();
  await expect(eingabe).toHaveValue("20,00");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await axe(page)).violations, colorScheme).toEqual([]);
  }
});

test("ein ungültiger Wert steht am Feld und geht beim Blättern nicht still verloren", async ({ page }, info) => {
  const { id, karte, eintraege, eingabe } = await vorbereiten(page, `Falsch-${info.project.name}`, "betrag");
  await eingabe.fill("12,345");
  await eingabe.blur();
  await expect(karte.getByRole("alert")).toContainText("Kein Betrag");
  await expect(eingabe).toHaveAttribute("aria-invalid", "true");
  await expect(eingabe).toHaveAccessibleDescription(/Kein Betrag/);

  await page.getByRole("button", { name: "Nächstes Dokument" }).click();
  const frage = page.getByRole("dialog", { name: "Eingabe verwerfen?" });
  await expect(frage).toBeVisible();
  expect((await axe(page)).violations).toEqual([]);
  await frage.getByRole("button", { name: "Abbrechen" }).click();
  await expect(eingabe).toHaveValue("12,345");
  await expect(eingabe).toBeFocused();
  expect(page.url()).toContain(id);

  await page.getByRole("button", { name: "Nächstes Dokument" }).click();
  await frage.getByRole("button", { name: "Verwerfen" }).click();
  await expect(page).not.toHaveURL(new RegExp(id));
  await expect(eingabe).toHaveValue("");
  expect(await eintraege()).toBe(0);
});

test("eine getippte Eingabe wird beim Seitenwechsel gespeichert, auch ohne das Feld zu verlassen", async ({
  page,
}, info) => {
  const { eintraege, eingabe } = await vorbereiten(page, `Weg-${info.project.name}`, "text");
  await eingabe.fill("Vertrag 7");
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/eingang/);
  await expect.poll(eintraege).toBe(1);
});

test("eine Wahl, die noch nicht gespeichert ist, geht beim Neuladen nicht unbemerkt verloren", async ({
  page,
}, info) => {
  const { karte, eintraege, eingabe } = await vorbereiten(page, `Neu-${info.project.name}`, "ja_nein");
  const fragen: string[] = [];
  page.on("dialog", async (d) => {
    fragen.push(d.type());
    await d.accept();
  });
  // Ohne offene Eingabe fragt der Browser nicht
  await eingabe.click();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(eingabe).toBeVisible();
  expect(fragen).toEqual([]);

  // Der Browser fragt nur, wenn auf der Seite schon etwas bedient wurde
  await karte.getByRole("heading", { name: "Eigene Felder" }).click();
  await eingabe.focus();
  await eingabe.selectOption("ja");
  expect(await eintraege()).toBe(0);
  await page.reload();
  expect(fragen).toEqual(["beforeunload"]);

  // Gespeichert fragt er nicht mehr
  await expect(eingabe).toHaveValue("");
  await karte.getByRole("heading", { name: "Eigene Felder" }).click();
  await eingabe.focus();
  await eingabe.selectOption("ja");
  await eingabe.blur();
  await expect(karte.getByRole("status").filter({ hasText: "Gespeichert" })).toBeVisible();
  await page.reload();
  await expect(eingabe).toHaveValue("ja");
  expect(fragen).toHaveLength(1);
});

test("scheitert das Nachladen, bleibt die Seite mit der laufenden Eingabe stehen und meldet es", async ({
  page,
}, info) => {
  const { id, eingabe } = await vorbereiten(page, `Netz-${info.project.name}`, "text");
  const titel = page.getByLabel("Titel (optional)");
  await page.route(`**/api/dokumente/${id}`, (route) => route.abort());
  await eingabe.fill("eins");
  await eingabe.press("Enter");
  await titel.pressSequentially("Lange Eingabe", { delay: 30 });
  const hinweis = page.getByRole("status").filter({ hasText: "ließ sich nicht nachladen" });
  await expect(hinweis).toBeVisible();
  await expect(titel).toHaveValue("Lange Eingabe");
  await expect(titel).toBeFocused();
  await expect(eingabe).toHaveValue("eins");
  expect((await axe(page)).violations).toEqual([]);

  await page.unroute(`**/api/dokumente/${id}`);
  await hinweis.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(hinweis).toHaveCount(0);
  await expect(titel).toHaveValue("Lange Eingabe");
});

for (const { fall, status, code } of [
  { fall: "nicht mehr angemeldet", status: 401 },
  { fall: "Zugriff entzogen", status: 403 },
  { fall: "gelöscht", status: 404 },
  { fall: "Zugriff nicht protokolliert", status: 503, code: "not_logged" },
])
  test(`${fall} (${status}): nach dem Nachladen bleibt vom Dokument nichts stehen`, async ({ page }, info) => {
    const { id, karte, eingabe, namen } = await vorbereiten(page, `Weg${status}-${info.project.name}`, "text");
    await page.route(`**/api/dokumente/${id}`, (route) => route.fulfill({ status, json: { fehler: "Nein", code } }));
    await eingabe.fill("eins");
    await eingabe.press("Enter");
    await expect(karte).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: namen[1] })).toHaveCount(0);
  });

test("ein halb getipptes Datum wird nicht gespeichert", async ({ page }, info) => {
  const { karte, eintraege, eingabe } = await vorbereiten(page, `Datum-${info.project.name}`, "datum");
  await eingabe.focus();
  await page.keyboard.type("0203");
  await eingabe.blur();
  await expect(karte.getByRole("alert")).toContainText("Datum unvollständig");
  await eingabe.fill("0020-03-02");
  await eingabe.blur();
  await expect(karte.getByRole("alert")).toContainText("Datum unvollständig");
  expect(await eintraege()).toBe(0);
  await eingabe.fill("2026-03-02");
  await eingabe.blur();
  await expect(karte.getByRole("status").filter({ hasText: "Gespeichert" })).toBeVisible();
  expect(await eintraege()).toBe(1);
});

test("ein Tag kommt mit einer Wahl aus der Liste dazu, auch mit der Tastatur", async ({ page }, info) => {
  const tags = [`Griff ${info.project.name} A`, `Griff ${info.project.name} B`];
  for (const name of tags) expect((await page.request.post("/api/tags", { data: { name } })).status()).toBe(201);
  const { karte } = await vorbereiten(page, `Griff-${info.project.name}`, "text");
  const knopf = karte.getByRole("button", { name: "Tag hinzufügen" });
  await knopf.focus();
  await page.keyboard.press("Enter");
  const suche = karte.getByRole("searchbox", { name: "Tags durchsuchen" });
  await expect(suche).toBeFocused();
  await suche.fill(tags[0]!);
  await page.keyboard.press("Enter");
  const liste = karte.getByRole("list", { name: "Tags", exact: true });
  await expect(liste).toContainText(tags[0]!);
  // Der Fokus bleibt in der Suche, damit gleich der nächste geht
  await expect(suche).toBeFocused();
  await suche.fill("Griff");
  await karte.getByRole("button", { name: tags[1]!, exact: true }).click();
  await expect(liste).toContainText(tags[1]!);
  await expect(suche).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(knopf).toBeFocused();
});

test("Einordnung steht oben, Angaben sind zugeklappt und gehen mit der Tastatur auf", async ({ page }, info) => {
  await vorbereiten(page, `Karten-${info.project.name}`, "text");
  const rechts = page.getByRole("tabpanel", { name: "Einordnung" });
  await expect(rechts.getByRole("heading", { level: 2 })).toHaveText(["Einordnung", "Tags und Felder", "Angaben"]);
  await expect(page.getByTestId("asn")).toBeHidden();
  await rechts.locator("summary", { hasText: "Angaben" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("asn")).toBeVisible();
});
