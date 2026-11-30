import { expect, test } from "@playwright/test";

test("Schnellmodus: mit Tasten einordnen, bis der Eingang leer ist", async ({ page }, info) => {
  const p = info.project.name;
  const namen = [`schnell-a-${p}.txt`, `schnell-b-${p}.txt`];
  await page.goto("/eingang");
  for (const name of namen)
    await page.getByTestId("upload").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  await expect(page.getByRole("link", { name: namen[1] })).toBeVisible();
  await page.getByRole("button", { name: "Schnell einordnen" }).click();
  await expect(page.getByText(/Schnellmodus: 1 bis 7/)).toBeVisible();

  // 2 = Geschäftsbriefe (zweite Art der Auswahl), Enter ordnet ein und öffnet das nächste
  const ersterTitel = await page.getByRole("heading", { level: 1 }).textContent();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await page.keyboard.press("2");
  await expect(einordnung.getByLabel("Art")).toHaveValue("geschaeftsbrief");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(ersterTitel ?? "");
  await expect(page).toHaveURL(/schnell=1/);
});

// #74: Enter ist im Schnellmodus gegen Wiederholung gesichert. Drei eigene Dokumente im Schnellmodus, gibt die Ids zurück
async function schnellmodus(page: import("@playwright/test").Page, name: string) {
  const namen = ["a", "b", "c"].map((x) => `${name}-${x}.txt`);
  await page.goto("/eingang");
  for (const n of namen)
    await page.getByTestId("upload").setInputFiles({ name: n, mimeType: "text/plain", buffer: Buffer.from(n) });
  await expect(page.getByRole("link", { name: namen[2] })).toBeVisible();
  await page.getByRole("button", { name: "Schnell einordnen" }).click();
  await expect(page.getByText(/Schnellmodus: 1 bis 7/)).toBeVisible();
}

const aktuellesDokument = (page: import("@playwright/test").Page) => page.url().split("?")[0]!.split("/").pop()!;

/** Wie oft der Verlauf eines Dokuments „Eingeordnet“ zeigt, also Versionen der Einordnung */
async function einordnungen(page: import("@playwright/test").Page, id: string) {
  await page.goto(`/dokumente/${id}`);
  await page.getByRole("tab", { name: "Verlauf" }).click();
  const verlauf = page.getByRole("region", { name: "Verlauf" });
  // Erst zählen, wenn der Verlauf geladen ist: der Eingang steht immer darin
  await expect(verlauf).toContainText("Eingegangen");
  return verlauf.getByText(/^Eingeordnet/).count();
}

test("Schnellmodus: zweimal Enter kurz nacheinander ordnet einmal ein", async ({ page }, info) => {
  await schnellmodus(page, `doppelt-${info.project.name}`);
  const erstes = aktuellesDokument(page);
  const titel = await page.getByRole("heading", { level: 1 }).textContent();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(titel ?? "");
  expect(await einordnungen(page, erstes)).toBe(1);
});

test("Schnellmodus: gehaltenes Enter ordnet nichts ungesehen ein", async ({ page }, info) => {
  await schnellmodus(page, `gehalten-${info.project.name}`);
  const erstes = aktuellesDokument(page);
  // Die Tastenwiederholung eines gehaltenen Enter: der Browser schickt keydown mit repeat = true
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++)
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }));
  });
  await page.waitForTimeout(1000);
  expect(aktuellesDokument(page)).toBe(erstes);
  expect(await einordnungen(page, erstes)).toBe(0);
});
