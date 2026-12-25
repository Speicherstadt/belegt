import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { eintraege, eintrag, karteOeffnen } from "./liste.ts";

const SUCHE = "Volltext in Dokumenten, Mails und Anhängen oder ASN";

async function ohneVerstoesse(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations, colorScheme).toEqual([]);
  }
}

test("jedes Dokument hat eine Archivnummer, sichtbar in Liste und Dokument und auffindbar über die Suche", async ({
  page,
}, info) => {
  const name = `asn-${info.project.name}.txt`;
  await page.goto("/archiv");
  await page.getByTestId("upload").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  const link = page.getByRole("link", { name });
  await expect(link).toBeVisible();
  await link.click();
  await karteOeffnen(page, "Angaben");
  const asn = (await page.getByTestId("asn").textContent())?.trim();
  expect(asn).toMatch(/^\d+$/);
  await expect(page.getByText("Archivnummer (ASN)")).toBeVisible();

  await page.goto("/archiv");
  const zeile = eintrag(page, name);
  // Eine eigene Zelle mit genau der Nummer (vor ihr steht für den Inhaber das Kästchen der Mehrfachauswahl)
  if (info.project.name === "handy") await expect(zeile).toContainText(`ASN ${asn} ·`);
  else await expect(zeile.getByRole("cell", { name: asn!, exact: true })).toBeVisible();
  await page.getByLabel(SUCHE).fill(`ASN ${asn}`);
  await expect(eintraege(page)).toHaveCount(1);
  await expect(link).toBeVisible();
  await ohneVerstoesse(page);
});

test("unter Quellen gibt es ein Trennblatt zum Herunterladen", async ({ page }) => {
  await page.goto("/quellen?bereich=scannen");
  await expect(page.getByRole("heading", { name: "Scannen" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Trennblatt herunterladen (PDF)" }).click();
  const datei = await download;
  expect(datei.suggestedFilename()).toBe("trennblatt.pdf");
  const pdf = await readFile((await datei.path())!);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  await ohneVerstoesse(page);
});

test("unter Quellen steht vor dem Trennblatt die Anleitung „Scanner anbinden“", async ({ page }) => {
  await page.goto("/quellen?bereich=scannen");
  const anleitung = page.getByRole("heading", { name: "Scanner anbinden" });
  const trennblatt = page.getByRole("heading", { name: "Scannen", exact: true });
  await expect(anleitung).toBeVisible();
  await expect(trennblatt).toBeVisible();
  const [a, t] = [await anleitung.boundingBox(), await trennblatt.boundingBox()];
  expect(a!.y).toBeLessThan(t!.y);
  // Die Schrittnummern sind der Listenmarker: ein flex-li hätte keinen
  const schritte = page.locator("section", { has: anleitung }).locator("ol > li");
  await expect(schritte).toHaveCount(3);
  for (const li of await schritte.all()) await expect(li).toHaveCSS("display", "list-item");
  for (const name of ["Anleitung zum Scannen", "Beispiel Brother und Fehlersuche"])
    await expect(page.getByRole("link", { name })).toHaveAttribute("href", /^https:\/\/belegt\.store\/scannen\.html#/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await ohneVerstoesse(page);
});
