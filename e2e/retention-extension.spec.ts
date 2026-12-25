import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { karteOeffnen } from "./liste.ts";

/*
 * Verlängerte Aufbewahrung (docs/fristen.md) am Beispiel eines Darlehensvertrags von 2023: Die gesetzliche Frist endet
 * am 31.12.2031 (Buchungsbeleg, 2023 + 8 Jahre, § 147 Abs. 3 und 4 AO) und bleibt stehen.
 */
test("Darlehensvertrag: bis auf Weiteres aufbewahren, später einen Tag festlegen, dann entfernen", async ({
  page,
}, info) => {
  const name = `Darlehensvertrag-${info.project.name}.pdf`;
  await page.goto("/eingang");
  await page
    .getByTestId("upload")
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) });
  await page.getByRole("link", { name }).click();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  const verlaengerung = page.locator("section", {
    has: page.getByRole("heading", { name: "Verlängerte Aufbewahrung" }),
  });
  // Ohne Einordnung gibt es keine Frist, die sich verlängern ließe
  await expect(einordnung.getByLabel("Art")).toBeVisible();
  await expect(verlaengerung).toHaveCount(0);
  await einordnung.getByLabel("Art").selectOption("beleg");
  await einordnung.getByLabel("Entstanden, empfangen oder abgesandt am").fill("2023-06-09");
  const url = page.url();
  await einordnung.getByRole("button", { name: "Einordnen und weiter", exact: true }).click();
  await expect(page).not.toHaveURL(url);
  await page.goto(url);

  await expect(verlaengerung.getByRole("button", { name: "Aufbewahrung verlängern" })).toBeHidden();
  await karteOeffnen(page, "Verlängerte Aufbewahrung");
  await expect(verlaengerung).toContainText("Aufbewahrt wird bis zum Fristende am 31.12.2031.");
  // Der Fokus bleibt beim Wechsel zwischen Stand und Formular in der Karte, statt auf <body> zu fallen
  await verlaengerung.getByRole("button", { name: "Aufbewahrung verlängern" }).focus();
  await page.keyboard.press("Enter");
  await expect(verlaengerung.getByLabel("Mindestens bis zu einem Tag")).toBeFocused();
  await verlaengerung.getByRole("button", { name: "Abbrechen" }).click();
  await expect(verlaengerung.getByRole("button", { name: "Aufbewahrung verlängern" })).toBeFocused();
  await verlaengerung.getByRole("button", { name: "Aufbewahrung verlängern" }).click();
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations).toEqual([]);

  // Ein Tag bis zum Fristende verlängert nichts: Meldung am Feld, nichts gespeichert
  const tag = verlaengerung.getByLabel("Mindestens bis", { exact: true });
  await tag.fill("2031-12-31");
  await verlaengerung.getByRole("button", { name: "Verlängerung speichern" }).click();
  await expect(verlaengerung.getByRole("alert")).toHaveText("Wähle einen Tag nach dem Fristende am 31.12.2031.");
  await expect(tag).toBeFocused();
  await expect(tag).toHaveAttribute("aria-invalid", "true");

  // Solange der Vertrag läuft: bis auf Weiteres
  await verlaengerung.getByLabel("Bis auf Weiteres").check();
  await verlaengerung.getByRole("button", { name: "Verlängerung speichern" }).click();
  await expect(verlaengerung).toContainText("Bis auf Weiteres.");
  await expect(verlaengerung.locator("p", { hasText: "Bis auf Weiteres." })).toBeFocused();
  await expect(einordnung).toContainText("bis 31.12.2031");

  // Nach Vertragsende ein Tag
  await verlaengerung.getByRole("button", { name: "Verlängerung ändern" }).click();
  await verlaengerung.getByLabel("Mindestens bis zu einem Tag").check();
  await verlaengerung.getByLabel("Mindestens bis", { exact: true }).fill("2041-12-31");
  await verlaengerung.getByRole("button", { name: "Verlängerung speichern" }).click();
  await expect(verlaengerung).toContainText("Mindestens bis 31.12.2041.");
  await expect(einordnung).toContainText("bis 31.12.2031");

  await page.getByRole("tab", { name: "Verlauf" }).click();
  const verlauf = page.locator("section", { has: page.getByRole("heading", { name: "Verlauf" }) });
  await expect(verlauf).toContainText("Aufbewahrung bis auf Weiteres verlängert");
  await expect(verlauf).toContainText("Aufbewahrung verlängert bis 31.12.2041");

  await page.getByRole("tab", { name: "Einordnung" }).click();
  // Zugeklappt sagt der Kopf der Karte, was gilt
  await expect(verlaengerung.locator("summary")).toContainText("bis 31.12.2041");
  await karteOeffnen(page, "Verlängerte Aufbewahrung");
  await verlaengerung.getByRole("button", { name: "Verlängerung entfernen" }).click();
  await expect(verlaengerung).toContainText("Aufbewahrt wird bis zum Fristende am 31.12.2031.");
});

test("nach Fristende: Mit Verlängerung gibt es keine Löschung zu beantragen, ohne sie wieder", async ({
  page,
}, info) => {
  const name = `Leasingvertrag-2012-${info.project.name}.pdf`;
  await page.goto("/eingang");
  await page
    .getByTestId("upload")
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) });
  await page.getByRole("link", { name }).click();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await einordnung.getByLabel("Art").selectOption("beleg");
  await einordnung.getByLabel("Entstanden, empfangen oder abgesandt am").fill("2012-05-10");
  const url = page.url();
  await einordnung.getByRole("button", { name: "Einordnen und weiter", exact: true }).click();
  await expect(page).not.toHaveURL(url);
  await page.goto(url);

  const verlaengerung = page.locator("section", {
    has: page.getByRole("heading", { name: "Verlängerte Aufbewahrung" }),
  });
  const loeschung = page.locator("section", { has: page.getByRole("heading", { name: "Löschung", exact: true }) });
  await karteOeffnen(page, "Verlängerte Aufbewahrung");
  await verlaengerung.getByRole("button", { name: "Aufbewahrung verlängern" }).click();
  await verlaengerung.getByLabel("Bis auf Weiteres").check();
  await verlaengerung.getByRole("button", { name: "Verlängerung speichern" }).click();
  await expect(verlaengerung).toContainText("Bis auf Weiteres.");
  await page.getByRole("tab", { name: "Weiteres" }).click();
  await expect(page.getByRole("tabpanel", { name: "Weiteres" })).toBeVisible();
  await expect(loeschung).toHaveCount(0);

  await page.getByRole("tab", { name: "Einordnung" }).click();
  await karteOeffnen(page, "Verlängerte Aufbewahrung");
  await verlaengerung.getByRole("button", { name: "Verlängerung entfernen" }).click();
  await expect(verlaengerung).toContainText("Aufbewahrt wird bis zum Fristende am 31.12.2020.");
  await page.getByRole("tab", { name: "Weiteres" }).click();
  await expect(loeschung.getByRole("button", { name: "Löschung beantragen" })).toBeVisible();
});
