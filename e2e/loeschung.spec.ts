import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("nach Fristende: Inhaber beantragt, die Steuerberatung bestätigt, übrig bleibt der Löschnachweis", async ({
  page,
  browser,
}, info) => {
  const name = `Beleg-2017-${info.project.name}.pdf`;
  await page.goto("/eingang");
  await page
    .getByTestId("upload")
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) });
  await page.getByRole("link", { name }).click();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await einordnung.getByLabel("Art").selectOption("beleg");
  await einordnung.getByLabel("Entstanden, empfangen oder abgesandt am").fill("2017-05-10");
  const einzuordnenUrl = page.url();
  await einordnung.getByRole("button", { name: "Einordnen und weiter", exact: true }).click();
  // Aus dem Eingang geht es zum nächsten Dokument; zurück zu diesem
  await expect(page).not.toHaveURL(einzuordnenUrl);
  await page.goto(einzuordnenUrl);

  await page.getByRole("tab", { name: "Weiteres" }).click();
  const loeschung = page.locator("section", { has: page.getByRole("heading", { name: "Löschung", exact: true }) });
  await expect(loeschung).toContainText("§ 147 Abs. 3 Satz 5 AO");
  await loeschung.getByRole("button", { name: "Löschung beantragen" }).click();
  await expect(loeschung).toContainText("Eine zweite Person bestätigt.");
  await expect(loeschung.getByRole("button", { name: "Löschung bestätigen" })).toHaveCount(0);
  const dokumentUrl = page.url();

  await page.goto("/zugaenge");
  await page.getByLabel("Rolle").selectOption("steuerberatung");
  await page.getByRole("button", { name: "Einladen" }).click();
  const link = await page.getByTestId("einmalwert").locator("code").textContent();

  const fremd = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const kanzlei = await fremd.newPage();
  try {
    await kanzlei.goto(link!);
    await kanzlei.getByLabel("E-Mail-Adresse").fill(`zweite-${info.project.name}@example.org`);
    await kanzlei.getByLabel("Passwort").fill("ein-langes-kanzlei-passwort");
    await kanzlei.getByRole("button", { name: "Konto anlegen" }).click();
    await expect(kanzlei.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    await kanzlei.goto("/fristen");
    const offen = kanzlei.locator("section", { has: kanzlei.getByRole("heading", { name: "Offene Löschungen" }) });
    const antrag = offen.getByRole("listitem").filter({ hasText: name });
    const axe = await new AxeBuilder({ page: kanzlei })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations).toEqual([]);
    await antrag.getByRole("button", { name: "Löschung bestätigen" }).click();
    const frage = kanzlei.getByRole("dialog", { name: `Löschung von „${name}“ bestätigen?` });
    await expect(frage.getByRole("button", { name: "Endgültig löschen" })).toBeDisabled();
    await frage.getByRole("checkbox").check();
    await frage.getByRole("button", { name: "Endgültig löschen" }).click();
    await expect(antrag).toHaveCount(0);
  } finally {
    await fremd.close();
  }

  await page.goto(dokumentUrl);
  await expect(
    page.locator("section", { has: page.getByRole("heading", { name: "Löschung", exact: true }) }),
  ).toContainText("Gelöscht am");
  await expect(page.getByRole("link", { name: "Original herunterladen" })).toHaveCount(0);
  await page.goto("/archiv");
  await expect(page.getByRole("link", { name })).toHaveCount(0);
  await page.getByRole("button", { name: "Gelöscht", exact: true }).click();
  await expect(page.getByRole("link", { name })).toBeVisible();
});

test("frei abgelegt: „Jetzt löschen“ fragt nach, „Abbrechen“ löscht nichts, erst das Bestätigen entfernt die Datei", async ({
  page,
}, info) => {
  const name = `Frei-${info.project.name}.pdf`;
  await page.goto("/eingang");
  await page
    .getByTestId("upload")
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) });
  await page.getByRole("link", { name }).click();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await einordnung.getByLabel("Art").selectOption("frei");
  const dokumentUrl = page.url();
  await einordnung.getByRole("button", { name: "Einordnen und weiter", exact: true }).click();
  // Aus dem Eingang geht es zum nächsten Dokument; zurück zu diesem
  await expect(page).not.toHaveURL(dokumentUrl);
  await page.goto(dokumentUrl);

  await page.getByRole("tab", { name: "Weiteres" }).click();
  const loeschung = page.locator("section", { has: page.getByRole("heading", { name: "Löschung", exact: true }) });
  const jetzt = loeschung.getByRole("button", { name: "Jetzt löschen" });
  const frage = page.getByRole("dialog", { name: "Dokument jetzt löschen?" });

  await jetzt.click();
  await expect(frage).toContainText(
    "Das Dokument wird endgültig gelöscht. Prüfwert und Verlauf bleiben. Das lässt sich nicht rückgängig machen.",
  );
  await expect(frage.getByRole("button", { name: "Abbrechen" })).toBeFocused();
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(frage).toBeHidden();
  await expect(jetzt).toBeFocused();

  await jetzt.click();
  await frage.getByRole("button", { name: "Abbrechen" }).click();
  await expect(frage).toBeHidden();
  await expect(jetzt).toBeFocused();
  await expect(loeschung).not.toContainText("Gelöscht am");
  await expect(page.getByRole("link", { name: "Original herunterladen" })).toBeVisible();

  await jetzt.click();
  await frage.getByRole("button", { name: "Jetzt löschen" }).click();
  await expect(loeschung).toContainText("Gelöscht am");
  await expect(page.getByRole("link", { name: "Original herunterladen" })).toHaveCount(0);
});

test("nachträglich als frei eingeordnet: kein „Jetzt löschen“, sondern der Antrag für die zweite Person", async ({
  page,
}, info) => {
  const name = `Umgeordnet-${info.project.name}.pdf`;
  await page.goto("/eingang");
  await page
    .getByTestId("upload")
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) });
  await page.getByRole("link", { name }).click();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await einordnung.getByLabel("Art").selectOption("beleg");
  await einordnung.getByLabel("Entstanden, empfangen oder abgesandt am").fill("2026-03-01");
  const dokumentUrl = page.url();
  await einordnung.getByRole("button", { name: "Einordnen und weiter", exact: true }).click();
  // Aus dem Eingang geht es zum nächsten Dokument; zurück zu diesem
  await expect(page).not.toHaveURL(dokumentUrl);
  await page.goto(dokumentUrl);
  // Erst wenn die Einordnung gespeichert ist, steht das Formular neu da; ein früherer Klick ginge verloren
  await expect(einordnung.locator("dl")).toContainText("31.12.2034");
  await einordnung.getByRole("button", { name: "Einordnung ändern" }).click();
  await einordnung.getByRole("combobox", { name: "Art" }).selectOption("frei");
  await einordnung.getByRole("button", { name: "Einordnen", exact: true }).click();

  await page.getByRole("tab", { name: "Weiteres" }).click();
  const loeschung = page.locator("section", { has: page.getByRole("heading", { name: "Löschung", exact: true }) });
  await expect(loeschung.getByRole("button", { name: "Löschung beantragen" })).toBeVisible();
  await expect(loeschung.getByRole("button", { name: "Jetzt löschen" })).toHaveCount(0);
});

test("wer allein arbeitet, findet bei den offenen Löschungen den Weg zu einer zweiten Person", async ({ page }) => {
  // Zugänge und Anträge aus anderen Tests zählen hier nicht
  const ich = await (await page.request.get("/api/ich")).json();
  await page.route("**/api/zugaenge", (route) => route.fulfill({ json: { zugaenge: [], einladungen: [] } }));
  await page.route("**/api/loeschungen", (route) =>
    route.fulfill({
      json: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          dokumentId: "00000000-0000-4000-8000-000000000002",
          dateiname: "Beleg-2010.pdf",
          beantragtVon: `nutzer:${ich.email}`,
          beantragtAm: "2026-12-01T10:00:00.000Z",
          bestaetigtVon: null,
          bestaetigtAm: null,
        },
      ],
    }),
  );
  await page.goto("/fristen");
  const offene = page.getByRole("region", { name: "Offene Löschungen" });
  await expect(offene).toContainText(
    "Deinen eigenen Antrag kannst du nicht bestätigen, und sonst darf es hier niemand.",
  );
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations).toEqual([]);
  await offene.getByRole("link", { name: "Zugänge" }).click();
  await expect(page).toHaveURL(/\/zugaenge$/);
});
