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
