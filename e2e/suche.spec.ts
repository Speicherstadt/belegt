import { expect, test } from "@playwright/test";

test("Suche in der Kopfzeile: Vorschläge beim Tippen, Enter führt ins Archiv", async ({ page }, info) => {
  const name = `kopfsuche-${info.project.name}.txt`;
  await page.goto("/eingang");
  await page.getByTestId("upload").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  await expect(page.getByRole("link", { name })).toBeVisible();

  await page.goto("/fristen");
  const feld = page.getByRole("searchbox", { name: "Suche in allen Dokumenten" });
  await expect(feld).toBeVisible();
  await page.keyboard.press("/");
  await expect(feld).toBeFocused();
  await feld.fill(`kopfsuche-${info.project.name}`);
  const treffer = page.getByRole("list", { name: "Treffer" });
  await expect(treffer.getByRole("link", { name })).toBeVisible();
  await feld.press("Enter");
  await expect(page).toHaveURL(/\/archiv\?suche=kopfsuche/);
});

test("Suche in der Kopfzeile: fragt beim Tippen erst nach einer Pause", async ({ page }) => {
  const gesucht: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    const suche = url.pathname === "/api/dokumente" && url.searchParams.get("suche");
    // Auch die Zahl einer gespeicherten Ansicht in der Seitenleiste fragt mit ihrem Suchtext
    if (suche && "tippprobe".startsWith(suche)) gesucht.push(suche);
  });
  await page.goto("/fristen");
  const feld = page.getByRole("searchbox", { name: "Suche in allen Dokumenten" });
  await feld.pressSequentially("tippprobe", { delay: 60 });
  await expect(page.getByText("Nichts gefunden")).toBeVisible();
  expect(gesucht).toEqual(["tippprobe"]);
});

test("Suchfeld im Archiv: fragt beim Tippen erst nach einer Pause, mit Enter sofort", async ({ page }) => {
  const gesucht: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    const suche = url.pathname === "/api/dokumente" && url.searchParams.get("suche");
    // Auch die Zahl einer gespeicherten Ansicht in der Seitenleiste fragt mit ihrem Suchtext
    if (suche && "archivprobe".startsWith(suche)) gesucht.push(suche);
  });
  await page.goto("/archiv");
  const feld = page.getByRole("searchbox", { name: "Volltext in Dokumenten" });
  await feld.pressSequentially("archivprobe", { delay: 60 });
  await expect(page.getByRole("heading", { name: /archivprobe/ })).toBeVisible();
  expect(gesucht).toEqual(["archivprobe"]);
  await expect(page).toHaveURL(/suche=archivprobe/);

  // Bei angehaltener Uhr endet die Pause nie: Nur Enter kann die Anfrage auslösen
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await feld.press("Backspace");
  await expect(feld).toHaveValue("archivprob");
  expect(gesucht).toEqual(["archivprobe"]);
  await feld.press("Enter");
  await expect.poll(() => gesucht).toEqual(["archivprobe", "archivprob"]);
});

test("Suchfeld im Archiv: ein Filter gleich nach dem Tippen fragt einmal, mit dem neuen Suchtext", async ({ page }) => {
  await page.goto("/archiv");
  const feld = page.getByRole("searchbox", { name: "Volltext in Dokumenten" });
  await expect(feld).toBeVisible();
  await page.waitForLoadState("networkidle");
  const gefragt: string[] = [];
  page.on("request", (r) => {
    const { pathname, searchParams } = new URL(r.url());
    if (pathname === "/api/dokumente" && searchParams.get("gruppe") === "offen")
      gefragt.push(searchParams.get("suche") ?? "");
  });
  // Bei angehaltener Uhr endet die Pause nie: Nur der Klick kann die Anfrage auslösen
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await feld.fill("filterprobe");
  await page.getByRole("button", { name: "Im Eingang", exact: true }).click();
  await expect.poll(() => gefragt).toEqual(["filterprobe"]);
});

test("mit Suchtext stehen die besten Treffer oben; die eigene Wahl steht in der Adresse", async ({ page }, info) => {
  const wort = `Rangwort${info.project.name}`;
  const hochladen = async (name: string) => {
    const multipart = { datei: { name, mimeType: "text/plain", buffer: Buffer.from(name) } };
    return (await (await page.request.post("/api/dokumente", { multipart })).json()) as { id: string };
  };
  await hochladen(`${wort}.txt`);
  // Zuletzt eingegangen, nennt das Wort aber nur in einer Notiz
  const spaeter = await hochladen(`nur-notiz-${info.project.name}.txt`);
  await page.request.post(`/api/dokumente/${spaeter.id}/notizen`, { data: { text: `Siehe ${wort}` } });
  const treffer = page.getByRole("link", { name: new RegExp(`^(${wort}|nur-notiz-${info.project.name})\\.txt$`) });
  const sortierung = page.getByLabel("Sortierung");

  await page.goto("/archiv?darstellung=liste");
  await expect(sortierung).toHaveValue("neu");
  await expect(sortierung.getByRole("option", { name: "Beste Treffer" })).toHaveCount(0);
  await page.getByRole("searchbox", { name: /^Volltext/ }).fill(wort);
  await expect(sortierung).toHaveValue("treffer");
  await expect(treffer).toHaveText([`${wort}.txt`, `nur-notiz-${info.project.name}.txt`]);
  await expect(page).not.toHaveURL(/sortierung=/);

  await sortierung.selectOption({ label: "Zuletzt eingegangen" });
  await expect(page).toHaveURL(/sortierung=neu/);
  await expect(treffer).toHaveText([`nur-notiz-${info.project.name}.txt`, `${wort}.txt`]);
  await page.reload();
  await expect(sortierung).toHaveValue("neu");

  // Das Blättern auf der Dokumentseite folgt der Reihenfolge der Liste
  await sortierung.selectOption({ label: "Beste Treffer" });
  await expect(treffer.first()).toHaveText(`${wort}.txt`);
  await treffer.first().click();
  await expect(page.getByText("1 von 2")).toBeVisible();
});

test.describe("ohne Service Worker", () => {
  // Was er weiterreicht, fängt page.route nicht ab
  test.use({ serviceWorkers: "block" });

  test("ein Fehler beim Laden der Liste steht sofort da, ohne weitere Anfragen", async ({ page }) => {
    await page.goto("/archiv");
    let anfragen = 0;
    await page.route(/\/api\/dokumente\?.*suche=kaputt/, (route) => {
      anfragen++;
      return route.fulfill({ status: 500, contentType: "application/json", body: '{"fehler":"kaputt"}' });
    });
    await page.getByRole("searchbox", { name: /^Volltext/ }).fill("kaputt");
    // Die Oberfläche wiederholt Abfragen nicht (src/main.tsx); mit Wiederholungen käme die Meldung erst nach 7 Sekunden
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 5_000 });
    expect(anfragen).toBe(1);
  });
});
