import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/** Die echte Antwort von /api/start, mit überschriebenen Zahlen: So hängt der Zustand nicht an Daten anderer Tests */
async function startMit(page: Page, zahlen: { gesamt: number; eingang: number }) {
  await page.route("**/api/start", async (route) => {
    const antwort = await route.fetch();
    await route.fulfill({ response: antwort, json: { ...(await antwort.json()), ...zahlen } });
  });
}

const axe = (page: Page) => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();

test("Karte „zu tun“: nach einem Upload führt der Knopf zum Eingang", async ({ page }, info) => {
  const name = `Schritt-${info.project.name}-${Date.now()}.pdf`;
  await page.goto("/eingang");
  await page
    .getByTestId("upload")
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) });
  await expect(page.getByRole("link", { name })).toBeVisible();

  await page.goto("/");
  const karte = page.getByRole("region", { name: /^Nächster Schritt \d+ Dokumente? einordnen$/ });
  await expect(karte.getByRole("heading", { level: 2, name: /^\d+ Dokumente? einordnen$/ })).toBeVisible();
  await expect(karte.getByRole("link")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await karte.getByRole("link", { name: "Dokumente einordnen" }).click();
  await expect(page).toHaveURL(/\/eingang$/);
});

test("Karte „leer“: Aufgabe, Knopf und „Andere Wege“ eingeklappt", async ({ page }) => {
  await startMit(page, { gesamt: 0, eingang: 0 });
  await page.goto("/");
  const karte = page.getByRole("region", { name: "Nächster Schritt Erstes Dokument hochladen" });
  await expect(karte.getByRole("link", { name: "Dokument hochladen" })).toHaveAttribute("href", "/eingang");

  const wege = page.locator("details", { hasText: "Andere Wege" });
  await expect(wege).not.toHaveAttribute("open", "");
  await expect(page.getByRole("link", { name: "Postfach verbinden" })).toBeHidden();
  await wege.getByText("Andere Wege").click();
  await expect(wege).toHaveAttribute("open", "");
  await expect(page.getByRole("link", { name: "Postfach verbinden" })).toHaveAttribute("href", "/quellen");
  await expect(page.getByRole("link", { name: "Aus Paperless-ngx übernehmen" })).toHaveAttribute(
    "href",
    "/quellen?bereich=umzug",
  );
  await expect(page.getByRole("link", { name: "Als App installieren" })).toHaveAttribute(
    "href",
    /belegt\.store\/eingang\.html#unterwegs-mit-dem-handy$/,
  );
  // Per Tastatur wieder zu
  await wege.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(wege).not.toHaveAttribute("open", "");
});

test("Karte „erledigt“: ruhig, ohne Knopf und ohne Andere Wege", async ({ page }) => {
  await startMit(page, { gesamt: 5, eingang: 0 });
  await page.goto("/");
  const karte = page.getByRole("region", { name: "Nächster Schritt Alles erledigt" });
  await expect(karte).toContainText("Im Eingang wartet nichts mehr.");
  await expect(karte.getByRole("link")).toHaveCount(0);
  await expect(page.getByText("Andere Wege")).toHaveCount(0);
});

for (const [zustand, zahlen] of [
  ["leer", { gesamt: 0, eingang: 0 }],
  ["zu tun", { gesamt: 20, eingang: 16 }],
  ["erledigt", { gesamt: 20, eingang: 0 }],
] as const) {
  test(`Startseite (${zustand}): ohne Verstöße gegen WCAG 2.2 AA, hell und dunkel, ohne seitliches Scrollen`, async ({
    page,
  }) => {
    await startMit(page, zahlen);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto("/");
      await expect(page.locator("#start-next-title")).toBeVisible();
      if (zustand === "leer") await page.locator("summary", { hasText: "Andere Wege" }).click();
      expect((await axe(page)).violations, colorScheme).toEqual([]);
      const ueberschuss = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(ueberschuss).toBeLessThanOrEqual(0);
    }
  });
}

/** Ablegen wie aus dem Dateimanager, wie e2e/ablegen.spec.ts */
async function ablegen(page: Page, dateiname: string) {
  await page.evaluate((n) => {
    const daten = new DataTransfer();
    daten.items.add(new File([`Inhalt ${n}`], n, { type: "text/plain" }));
    window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: daten, bubbles: true, cancelable: true }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: daten, bubbles: true, cancelable: true }));
  }, dateiname);
}

test("Datei auf die Startseite gezogen: die Karte zählt das neue Dokument mit", async ({ page }, info) => {
  await page.goto("/");
  const titel = page.locator("#start-next-title");
  await expect(titel).toBeVisible();
  // Die Karte lädt ausdrücklich dazu ein: „Lade eines hoch oder ziehe Dateien auf diese Seite.“
  const vorher = Number(/^(\d+) Dokumente? einordnen$/.exec((await titel.textContent()) ?? "")?.[1] ?? 0);
  await ablegen(page, `schritt-ablegen-${info.project.name}-${Date.now()}.txt`);
  await expect(page.getByRole("status").filter({ hasText: "aufgenommen" })).toContainText("1 Dokument aufgenommen");
  await expect(titel).toHaveText(`${vorher + 1} ${vorher + 1 === 1 ? "Dokument" : "Dokumente"} einordnen`);
});
