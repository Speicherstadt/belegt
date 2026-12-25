import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { TEST_APP } from "../server/mail/test-microsoft.ts";

async function axeHellUndDunkel(page: Page, was: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations, `${was}, ${colorScheme}`).toEqual([]);
  }
}

/** Entfernt, was ein Lauf angelegt hat; auch nach einem Abbruch, die übrigen Tests erwarten eine leere Karte */
async function aufraeumen(page: Page) {
  const quellen = (await (await page.request.get("/api/quellen")).json()) as { id: string; benutzer: string }[];
  for (const q of quellen.filter((x) => x.benutzer.endsWith("@firma.example")))
    await page.request.delete(`/api/quellen/${q.id}`);
  await page.request.delete("/api/firmenzugang");
}
test.beforeEach(({ page }) => aufraeumen(page));
test.afterEach(({ page }) => aufraeumen(page));

test("Firmenzugang einrichten, Postfächer auswählen, neues Postfach nur als Hinweis", async ({ page }) => {
  await page.goto("/quellen");
  const karte = page.locator("section", { has: page.getByRole("heading", { name: "Ganze Firma aus Microsoft 365" }) });
  await karte.getByRole("button", { name: "Firmenzugang einrichten" }).click();
  await expect(karte.getByRole("heading", { name: "Firmenzugang einrichten" })).toBeFocused();
  await karte.getByLabel("Mandant").fill(TEST_APP.mandant);
  await karte.getByLabel("Anwendungs-ID").fill(TEST_APP.clientId);
  await karte.getByLabel("Geheimer Clientschlüssel").fill("falsch");
  await karte.getByLabel("Postfach zum Prüfen").fill("anna@firma.example");
  await axeHellUndDunkel(page, "Formular");

  // Falsches Geheimnis: Meldung mit Fokus, Eingaben bleiben, der Knopf führt ins Feld
  await karte.getByRole("button", { name: "Zugang prüfen und speichern" }).click();
  const meldung = karte.getByRole("alert");
  await expect(meldung).toContainText("Die App konnte sich nicht anmelden.");
  await expect(meldung).toBeFocused();
  await expect(karte.getByLabel("Mandant")).toHaveValue(TEST_APP.mandant);
  await axeHellUndDunkel(page, "Fehler");
  await meldung.getByRole("button", { name: "Clientschlüssel neu eingeben" }).click();
  await expect(karte.getByLabel("Geheimer Clientschlüssel")).toBeFocused();
  await karte.getByLabel("Geheimer Clientschlüssel").fill(TEST_APP.geheimnis);
  await karte.getByRole("button", { name: "Zugang prüfen und speichern" }).click();
  await expect(karte.getByRole("status").filter({ hasText: "Firmenzugang gespeichert." })).toBeFocused();

  // Vorgabe: alle Ordner, kein Postfach
  await expect(karte.getByLabel("Alle Ordner, auch Unterordner und künftige")).toBeChecked();
  await expect(karte.getByRole("button", { name: "0 Postfächer anbinden" })).toBeDisabled();
  await karte.getByLabel("Alle freien auswählen").check();
  await karte.getByLabel("Bernd Birke").uncheck();
  await axeHellUndDunkel(page, "Auswahl");
  await karte.getByRole("button", { name: "3 Postfächer anbinden" }).click();

  // Das gesperrte Postfach scheitert mit Grund und bleibt ausgewählt, die anderen sind angebunden
  await expect(karte.getByText("2 Postfächer angebunden.")).toBeVisible();
  await expect(karte.getByRole("alert")).toContainText("1 Postfach nicht angebunden.");
  await expect(karte.getByRole("alert")).toContainText("gesperrt@firma.example: Exchange lässt die App nicht hinein");
  await expect(karte.getByRole("alert")).toBeFocused();
  await expect(karte.getByLabel("Gesine Gesperrt")).toBeChecked();
  await expect(karte.getByRole("listitem").filter({ hasText: "Anna Ahorn" })).toContainText("angebunden: alle Ordner");
  await axeHellUndDunkel(page, "Angebunden");

  // Der Abgleich findet Clara: ein Hinweis, keine Quelle
  await karte.getByRole("button", { name: "Jetzt abgleichen" }).click();
  await expect(karte.getByText("1 neues Postfach in Microsoft 365.")).toBeVisible();
  await expect(karte.getByRole("listitem").filter({ hasText: "Clara Conrad" })).toContainText("neu");
  await axeHellUndDunkel(page, "Hinweis");
  const quellen = await (await page.request.get("/api/quellen")).json();
  expect(quellen.filter((q: { benutzer: string }) => q.benutzer.startsWith("clara"))).toEqual([]);
  await karte.getByRole("button", { name: "Hinweis bestätigen" }).click();
  await expect(karte.getByText("1 neues Postfach in Microsoft 365.")).toHaveCount(0);
  await expect(karte.getByRole("status").filter({ hasText: "Hinweis bestätigt." })).toBeFocused();

  // Ein anderer Mandant geht nicht unter angebundenen Postfächern; die Meldung nennt den eingetragenen
  await karte.getByRole("button", { name: "Firmenzugang ändern" }).click();
  await karte.getByLabel("Mandant").fill("andere.example");
  await karte.getByLabel("Geheimer Clientschlüssel").fill(TEST_APP.geheimnis);
  await karte.getByLabel("Postfach zum Prüfen").fill("anna@firma.example");
  await karte.getByRole("button", { name: "Zugang prüfen und speichern" }).click();
  await expect(meldung).toContainText(`Bisher ist „${TEST_APP.mandant}“ eingetragen.`);
  await axeHellUndDunkel(page, "Anderer Mandant");
  await meldung.getByRole("button", { name: "Mandant ändern" }).click();
  await expect(karte.getByLabel("Mandant")).toBeFocused();
  await karte.getByRole("button", { name: "Abbrechen" }).click();

  // Entfernen geht erst, wenn alles daraus entfernt oder deaktiviert ist
  await karte.getByRole("button", { name: "Firmenzugang entfernen" }).click();
  const dialog = page.getByRole("dialog", { name: "Firmenzugang entfernen?" });
  await dialog.getByRole("button", { name: "Firmenzugang entfernen" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Es sind noch Postfächer aus diesem Zugang angebunden.");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  const deaktivieren = page.getByRole("button", { name: /^Postfach „.*@firma\.example \(.*“ deaktivieren$/ });
  await expect(deaktivieren).toHaveCount(2);
  for (const uebrig of [1, 0]) {
    await deaktivieren.first().click();
    await expect(deaktivieren).toHaveCount(uebrig);
  }
  await expect(page.getByText("deaktiviert, kein Abruf")).toHaveCount(2);
  const eintraege = page.getByRole("listitem").filter({ hasText: "@outlook.office365.com" });
  await expect(eintraege).toHaveCount(2);
  await expect(eintraege.getByRole("button", { name: "Jetzt abrufen" })).toHaveCount(0);
  await expect(karte.getByRole("listitem").filter({ hasText: "Anna Ahorn" })).toContainText("deaktiviert: alle Ordner");
  await axeHellUndDunkel(page, "Deaktiviert");
  await karte.getByRole("button", { name: "Firmenzugang entfernen" }).click();
  await dialog.getByRole("button", { name: "Firmenzugang entfernen" }).click();
  await expect(karte.getByRole("status").filter({ hasText: "Firmenzugang entfernt." })).toBeFocused();
  await expect(karte.getByRole("button", { name: "Firmenzugang einrichten" })).toBeVisible();
  // Die Quellen bleiben, einschalten lassen sie sich ohne den Zugang nicht
  await page.getByRole("button", { name: "Postfach „anna@firma.example (alle Ordner)“ aktivieren" }).click();
  await expect(page.getByRole("alert")).toContainText("Der Firmenzugang zu diesem Postfach ist entfernt.");
});

test("Ein Postfach mit allen Ordnern ist ein Eintrag, einzelne Ordner sind je einer", async ({ page }) => {
  const zugang = await page.request.put("/api/firmenzugang", { data: { ...TEST_APP, postfach: "anna@firma.example" } });
  expect(zugang.status()).toBe(200);
  await page.goto("/quellen");
  const karte = page.locator("section", { has: page.getByRole("heading", { name: "Ganze Firma aus Microsoft 365" }) });
  await karte.getByLabel("Anna Ahorn").check();
  await karte.getByRole("button", { name: "1 Postfach anbinden" }).click();
  await expect(karte.getByText("1 Postfach angebunden.")).toBeVisible();

  // Ein Postfach ist eine Zeile, die Ordner stehen nach dem Abruf darunter
  const anna = page
    .getByRole("listitem")
    .filter({ hasText: "anna@firma.example (alle Ordner) · IMAP (Microsoft 365)" });
  await expect(anna).toHaveCount(1);
  await anna.getByRole("button", { name: "Jetzt abrufen" }).click();
  await expect(page.getByText("0 neu, 0 schon vorhanden")).toBeVisible();
  await anna.getByText("Welche Ordner?").click();
  await expect(anna.getByRole("listitem")).toHaveText(["INBOX", "Gesendete Elemente", "Kunden", "Entwürfe"]);
  await expect(anna.getByText("Ausgenommen")).toBeVisible();
  await axeHellUndDunkel(page, "Ordner");
  await anna
    .getByRole("button", { name: /ändern$/ })
    .first()
    .click();
  await expect(anna.getByLabel("Name")).toBeVisible();
  await expect(anna.getByLabel("Ordner", { exact: true })).toHaveCount(0);
  await anna.getByRole("button", { name: "Abbrechen" }).click();

  // Nur einzelne Ordner: je Ordner eine Zeile
  await karte.getByLabel("Bernd Birke").check();
  await karte.getByLabel("Nur Posteingang und Gesendet, ohne Unterordner").check();
  await expect(karte.getByLabel("Posteingang", { exact: true })).toBeChecked();
  await expect(karte.getByLabel("Gesendet", { exact: true })).toBeChecked();
  await axeHellUndDunkel(page, "Einzelne Ordner");
  await karte.getByRole("button", { name: "1 Postfach anbinden" }).click();
  await expect(karte.getByRole("listitem").filter({ hasText: "Bernd Birke" })).toContainText(
    "angebunden: INBOX, Gesendete Elemente",
  );
  await expect(page.getByText(/^bernd@firma\.example \(Posteingang\) · IMAP \(Microsoft 365\)/)).toBeVisible();
});
