import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { eintraege, eintrag, filterOeffnen } from "./liste.ts";

test("Filter klappen hinter einem Knopf auf, aktive bleiben als Marken sichtbar und einzeln entfernbar", async ({
  page,
}, info) => {
  const kennung = `marke-${info.project.name}`;
  const tag = await (await page.request.post("/api/tags", { data: { name: `Tag ${kennung}` } })).json();
  const partei = await (await page.request.post("/api/korrespondenten", { data: { name: `Firma ${kennung}` } })).json();
  await page.goto("/archiv");
  for (const name of [`${kennung}-a.bin`, `${kennung}-b.bin`])
    await page
      .getByTestId("upload")
      .setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(name) });
  const link = page.getByRole("link", { name: `${kennung}-a.bin` });
  await expect(link).toBeVisible();
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  await page.request.post(`/api/dokumente/${id}/ordnung`, {
    data: { tagsHinzu: [tag.id], korrespondent: partei.id },
  });

  await page.goto("/archiv");
  const knopf = page.getByRole("button", { name: /^Filter( \d|$)/ });
  await expect(knopf).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("combobox", { name: "Zeitraum" })).toHaveCount(0);
  await filterOeffnen(page);
  await page.getByRole("combobox", { name: "Zeitraum" }).selectOption({ label: "Dieses Jahr" });
  await expect(knopf).toHaveAccessibleName("Filter 1 aktiv");

  // Aus der Adresse kommen die Filter zugeklappt, mit allem, was gilt, als Marken
  await page.goto(`/archiv?tags=${tag.id}&korrespondent=${partei.id}&suche=${kennung}`);
  const marken = page.getByRole("list", { name: "Aktive Filter" });
  await expect(marken.getByRole("listitem")).toHaveText([/^Tag: Tag marke/, /^Korrespondent: Firma marke/]);
  await expect(knopf).toHaveAttribute("aria-expanded", "false");
  await expect(eintraege(page)).toHaveCount(1);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations, colorScheme).toEqual([]);
  }

  await marken.getByRole("button", { name: `Filter Tag: Tag ${kennung} aufheben` }).click();
  await expect(page).not.toHaveURL(/tags=/);
  await expect(page).toHaveURL(/korrespondent=/);
  await expect(marken.getByRole("button")).toBeFocused();
  // Zurücksetzen nimmt die Marken weg, die Suche daneben bleibt
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(marken).toHaveCount(0);
  await expect(knopf).toBeFocused();
  await expect(page).toHaveURL(/suche=/);
  await expect(eintraege(page)).toHaveCount(2);
});

test.describe("bei 390 px Breite", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("die Liste steht untereinander, nichts ragt heraus, und das erste Dokument kommt früh", async ({
    page,
  }, info) => {
    const name = `schmal-${info.project.name}-${"x".repeat(80)}.bin`;
    await page.goto("/archiv");
    await page
      .getByTestId("upload")
      .setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(name) });
    const zeile = eintrag(page, name);
    await expect(zeile).toContainText("Im Eingang");
    await expect(zeile).toContainText("ASN");
    await expect(page.getByRole("table")).toHaveCount(0);
    const oben = await eintraege(page)
      .first()
      .evaluate((e) => e.getBoundingClientRect().top + scrollY);
    expect(oben).toBeLessThan(600);

    for (const pfad of ["/archiv", "/eingang"]) {
      await page.goto(pfad);
      await expect(zeile).toBeVisible();
      if (pfad === "/archiv") await filterOeffnen(page);
      const ueber = await page.evaluate(() => {
        const liste = document.querySelector('section[aria-label="Dokumente"]')!;
        return [document.documentElement.scrollWidth - innerWidth, liste.scrollWidth - liste.clientWidth];
      });
      expect(ueber, pfad).toEqual([0, 0]);
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(axe.violations, pfad).toEqual([]);
    }
    // Wählen mit der Tastatur
    await zeile.getByRole("checkbox").focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("toolbar", { name: "Auswahl" })).toBeVisible();
  });
});
