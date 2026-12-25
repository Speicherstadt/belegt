import { expect, type Page } from "@playwright/test";

/** Die Dokumente der Liste in Archiv und Eingang: am Desktop Zeilen der Tabelle, am Handy Einträge der Liste */
export const eintraege = (page: Page) =>
  page.getByRole("region", { name: "Dokumente", exact: true }).locator("tbody tr, li");

/** Ein Dokument der Liste nach einem Text darin */
export const eintrag = (page: Page, text: string) => eintraege(page).filter({ hasText: text });

/** Klappt im Archiv die Filter hinter dem Knopf „Filter“ auf */
export async function filterOeffnen(page: Page) {
  const knopf = page.getByRole("button", { name: /^Filter( \d|$)/ });
  await knopf.click();
  await expect(knopf).toHaveAttribute("aria-expanded", "true");
}

/** Klappt eine zugeklappte Karte der Dokumentseite auf, mit der Tastatur */
export const karteOeffnen = (page: Page, titel: string) => page.locator("summary", { hasText: titel }).press("Enter");
