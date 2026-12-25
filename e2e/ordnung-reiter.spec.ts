import { expect, test } from "@playwright/test";

test("Tags und Felder in Reitern mit Filter nach Namen", async ({ page }, info) => {
  const p = info.project.name;
  await page.request.post("/api/tags", { data: { name: `Reiter Apfel ${p}`, farbe: "gruen" } });
  await page.request.post("/api/tags", { data: { name: `Reiter Birne ${p}`, farbe: "gelb" } });
  await page.goto("/ordnung");
  await expect(page.getByRole("tab", { name: "Korrespondenten" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Tags" }).click();
  await expect(page).toHaveURL(/bereich=tags/);
  const tags = page.locator("section", { has: page.getByRole("heading", { name: "Tags", exact: true }) });
  await expect(tags.getByText(`Reiter Birne ${p}`)).toBeVisible();
  await page.getByRole("searchbox", { name: "Nach Namen filtern" }).fill(`Apfel ${p}`);
  await expect(tags.getByText(`Reiter Apfel ${p}`)).toBeVisible();
  await expect(tags.getByText(`Reiter Birne ${p}`)).toHaveCount(0);
});

test("schmaler Bildschirm: der Reiter mit dem Fokus steht ganz in der Leiste", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/ordnung");
  const leiste = page.getByRole("tablist");
  const reiter = page.getByRole("tab");
  const kasten = (e: Element) => ({ links: e.getBoundingClientRect().left, rechts: e.getBoundingClientRect().right });
  await expect(reiter.first()).toBeVisible();
  await reiter.first().focus();
  for (let i = 0; i < (await reiter.count()); i++) {
    const eintrag = reiter.nth(i);
    await expect(eintrag).toBeFocused();
    const [zeile, fokus] = [await leiste.evaluate(kasten), await eintrag.evaluate(kasten)];
    expect(fokus.links, `Reiter ${i + 1}`).toBeGreaterThanOrEqual(zeile.links - 1);
    expect(fokus.rechts, `Reiter ${i + 1}`).toBeLessThanOrEqual(zeile.rechts + 1);
    await page.keyboard.press("Tab");
  }
});
