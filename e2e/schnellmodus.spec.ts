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

// Enter gehört dem Element mit dem Fokus: Sonst wäre das Dokument versiegelt und jahrelang gesperrt, ohne dass es jemand wollte
test("Schnellmodus: Enter im eigenen Feld, in der Tagsuche und auf einer Karte ordnet nicht ein", async ({
  page,
}, info) => {
  const kennung = `enter-${info.project.name}`;
  await page.request.post("/api/felder", { data: { name: kennung, typ: "betrag" } });
  await page.request.post("/api/tags", { data: { name: `Tag ${kennung}` } });
  await schnellmodus(page, kennung);
  const id = aktuellesDokument(page);
  const stand = async () => (await page.request.get(`/api/dokumente/${id}`)).json();
  const karte = page.getByRole("region", { name: "Tags und Felder" });

  const feld = karte.getByLabel(new RegExp(`^${kennung}`));
  await feld.fill("12,50");
  await feld.press("Enter");
  await expect(karte.getByRole("status").filter({ hasText: "Gespeichert" })).toBeVisible();

  await karte.getByRole("button", { name: "Tag hinzufügen" }).click();
  const suche = karte.getByRole("searchbox", { name: "Tags durchsuchen" });
  await suche.fill(`Tag ${kennung}`);
  await suche.press("Enter");
  await expect.poll(async () => (await stand()).tags.length).toBe(1);
  await suche.press("Escape");

  await page.locator("summary", { hasText: "Angaben" }).press("Enter");
  await expect(page.getByTestId("asn")).toBeVisible();
  // Auswahl und Verweis außerhalb des Formulars
  await karte.getByLabel("Dokumenttyp").press("Enter");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1000);
  expect(aktuellesDokument(page)).toBe(id);
  expect((await stand()).einordnung).toBeNull();

  // Aus dem Formular selbst ordnet Enter weiter ein, auch aus einem Textfeld
  await page.getByLabel("Titel (optional)").press("Enter");
  await expect(page).not.toHaveURL(new RegExp(id));
  expect((await stand()).einordnung).not.toBeNull();
});

test("Schnellmodus: Bei offener Rückfrage ändert eine Ziffer die Art nicht", async ({ page }, info) => {
  const kennung = `frage-${info.project.name}`;
  await page.request.post("/api/felder", { data: { name: kennung, typ: "betrag" } });
  await schnellmodus(page, kennung);
  const karte = page.getByRole("region", { name: "Tags und Felder" });
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  const art = einordnung.getByLabel("Art");
  const vorher = await art.inputValue();
  await karte.getByLabel(new RegExp(`^${kennung}`)).fill("12,345");
  await page.getByRole("button", { name: "Nächstes Dokument" }).click();
  await expect(page.getByRole("dialog", { name: "Eingabe verwerfen?" })).toBeVisible();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement).blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
  });
  await page.waitForTimeout(300);
  await expect(art).toHaveValue(vorher);
});
