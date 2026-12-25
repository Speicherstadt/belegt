import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { TEST_ADMIN, testKeyFile } from "../server/mail/test-google.ts";

async function axeHellUndDunkel(page: Page, was: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations, `${was}, ${colorScheme}`).toEqual([]);
  }
}

/** Entfernt, was ein Lauf angelegt hat; auch nach einem Abbruch */
async function aufraeumen(page: Page) {
  const quellen = (await (await page.request.get("/api/quellen")).json()) as { id: string; art: string }[];
  for (const q of quellen.filter((x) => x.art === "gmail")) await page.request.delete(`/api/quellen/${q.id}`);
  await page.request.delete("/api/firmenzugang?anbieter=google");
}
test.beforeEach(({ page }) => aufraeumen(page));
test.afterEach(({ page }) => aufraeumen(page));

test("Google Workspace: Schlüsseldatei hinterlegen, Postfach anbinden, abrufen, nur lesend", async ({ page }) => {
  await page.goto("/quellen");
  const karte = page.locator("section", {
    has: page.getByRole("heading", { name: "Ganze Firma aus Google Workspace" }),
  });
  await karte.getByRole("button", { name: "Firmenzugang einrichten" }).click();
  await expect(karte.getByRole("heading", { name: "Firmenzugang einrichten" })).toBeFocused();
  const datei = (inhalt: string) => ({
    name: "belegt.json",
    mimeType: "application/json",
    buffer: Buffer.from(inhalt),
  });
  await karte.getByLabel("Schlüsseldatei des Dienstkontos").setInputFiles(datei("{}"));
  await karte.getByLabel("Konto für die Nutzerliste").fill(TEST_ADMIN);
  await karte.getByLabel("Postfach zum Prüfen").fill("fremd@firma.example");
  await axeHellUndDunkel(page, "Formular");

  // Falsche Datei: die Meldung führt ins Feld
  const absenden = karte.getByRole("button", { name: "Zugang prüfen und speichern" });
  await absenden.click();
  const meldung = karte.getByRole("alert");
  await expect(meldung).toContainText("Eine Angabe passt nicht.");
  await expect(karte.getByLabel("Schlüsseldatei des Dienstkontos")).toHaveAttribute("aria-invalid", "true");
  await karte.getByLabel("Schlüsseldatei des Dienstkontos").setInputFiles(datei(testKeyFile()));

  // Unbekanntes Postfach: Eingaben bleiben, auch die Datei
  await absenden.click();
  await expect(meldung).toContainText("Das Postfach lässt sich nicht öffnen.");
  await axeHellUndDunkel(page, "Fehler");
  await meldung.getByRole("button", { name: "Postfach ändern" }).click();
  await karte.getByLabel("Postfach zum Prüfen").fill("gerda@firma.example");
  await absenden.click();
  await expect(karte.getByRole("status").filter({ hasText: "Firmenzugang gespeichert." })).toBeFocused();
  await expect(karte.getByText("Domain firma.example")).toBeVisible();

  await expect(karte.getByLabel("Alle Mails, gleich mit welchem Label")).toBeChecked();
  await karte.getByLabel("Gerda Google").check();
  await axeHellUndDunkel(page, "Auswahl");
  await karte.getByRole("button", { name: "1 Postfach anbinden" }).click();
  await expect(karte.getByText("1 Postfach angebunden.")).toBeVisible();

  const gerda = page.getByRole("listitem").filter({ hasText: "gerda@firma.example (alle Ordner) · Gmail API" });
  await expect(gerda).toHaveCount(1);
  await gerda.getByRole("button", { name: "Jetzt abrufen" }).click();
  // Die Mail im Spam bleibt draußen; am zweiten Gerät ist die erste schon im Archiv
  await expect(page.getByText(/^(1 neu, 0|0 neu, 1) schon vorhanden/)).toBeVisible();
  await expect(gerda.getByText("Belegt hat bei Google Workspace nur Leserechte")).toBeVisible();
  await expect(gerda.getByRole("button", { name: "Aktion ändern" })).toHaveCount(0);
  await expect(gerda.getByText("Ausgenommen: Spam, Papierkorb, Entwürfe und Chats.")).toBeVisible();
  await gerda.getByRole("button", { name: /„gerda.*ändern$/ }).click();
  await expect(gerda.getByLabel("Name")).toBeVisible();
  await expect(gerda.getByLabel("Ordner", { exact: true })).toHaveCount(0);
  await axeHellUndDunkel(page, "Angebunden");
});
