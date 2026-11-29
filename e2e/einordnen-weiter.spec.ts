import { expect, test } from "@playwright/test";

const einordnungsKarte = (page: import("@playwright/test").Page) =>
  page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });

test("aus dem Eingang: ein Knopf „Einordnen und weiter“, nach dem letzten Dokument zurück in den Eingang", async ({
  page,
}, info) => {
  const p = info.project.name;
  const namen = [`weiter-a-${p}.txt`, `weiter-b-${p}.txt`];
  await page.goto("/eingang");
  for (const name of namen)
    await page.getByTestId("upload").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  await expect(page.getByRole("link", { name: namen[1] })).toBeVisible();

  // Die Liste ist geordnet; das nächste Dokument ist das folgende der beiden eigenen
  const links = page.getByRole("link", { name: new RegExp(`^weiter-[ab]-${p}\\.txt$`) });
  const href = async (n: number) => (await links.nth(n).getAttribute("href"))!;
  const [erste, zweite] = [(await links.nth(0).textContent())!, (await links.nth(1).textContent())!];
  const [id1, id2] = [(await href(0)).split("/").pop()!, (await href(1)).split("/").pop()!];
  await links.nth(0).click();
  await expect(page.getByRole("heading", { level: 1, name: erste })).toBeVisible();

  const karte = einordnungsKarte(page);
  await expect(karte.getByRole("button", { name: "Einordnen und weiter", exact: true })).toBeVisible();
  await expect(karte.getByRole("button", { name: "Einordnen", exact: true })).toHaveCount(0);
  await expect(karte.getByRole("button", { name: /^Einordnen/ })).toHaveCount(1);
  await expect(karte.locator("[aria-live=polite]")).toBeVisible();

  await karte.getByLabel("Art").selectOption("frei");
  await karte.getByRole("button", { name: "Einordnen und weiter", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/dokumente/${id2}$`));
  await expect(page.getByRole("heading", { level: 1, name: zweite, exact: true })).toBeVisible();

  // Listenende deterministisch: die gemerkte Liste endet beim zweiten eigenen Dokument
  await page.evaluate(
    ([a, b]) => sessionStorage.setItem("belegt.blaettern", JSON.stringify({ ids: [a, b], zurueck: "/eingang" })),
    [id1, id2],
  );
  await page.reload();
  await karte.getByLabel("Art").selectOption("frei");
  // Enter im Feld löst aus dem Eingang „Einordnen und weiter“ aus
  await karte.getByLabel(/^Titel/).fill("Enter geht weiter");
  await karte.getByLabel(/^Titel/).press("Enter");
  await expect(page).toHaveURL(/\/eingang$/);
  // Beide sind eingeordnet; die Eingangsliste zu prüfen bewiese beim Laden nichts
  for (const id of [id1, id2]) {
    await page.goto(`/dokumente/${id}`);
    await expect(page.getByRole("button", { name: "Einordnung ändern" })).toBeVisible();
  }
});

test("Archiv mit Nachbar: „Einordnen“ zuerst und Hauptknopf, Enter ordnet ein und bleibt", async ({ page }, info) => {
  const p = info.project.name;
  const namen = [`weiter-n1-${p}.txt`, `weiter-n2-${p}.txt`];
  await page.goto("/eingang");
  for (const name of namen)
    await page.getByTestId("upload").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  await expect(page.getByRole("link", { name: namen[1] })).toBeVisible();
  const ids = await Promise.all(
    namen.map(
      async (name) => (await page.getByRole("link", { name, exact: true }).getAttribute("href"))!.split("/").pop()!,
    ),
  );
  const frisch = await page.context().newPage();
  try {
    await frisch.goto("/");
    await frisch.evaluate((liste) => sessionStorage.setItem("belegt.blaettern", JSON.stringify(liste)), {
      ids,
      zurueck: "/archiv",
    });
    await frisch.goto(`/dokumente/${ids[0]}`);
    const karte = einordnungsKarte(frisch);
    const knoepfe = karte.getByRole("button", { name: /^Einordnen/ });
    await expect(knoepfe).toHaveCount(2);
    await expect(knoepfe.nth(0)).toHaveAccessibleName("Einordnen");
    await expect(knoepfe.nth(1)).toHaveAccessibleName("Einordnen und weiter");
    await expect(knoepfe.nth(0)).toHaveClass(/bg-primary/);

    await karte.getByLabel("Art").selectOption("frei");
    await karte.getByLabel(/^Titel/).fill("Enter bleibt");
    await karte.getByLabel(/^Titel/).press("Enter");
    await expect(frisch.getByRole("button", { name: "Einordnung ändern" })).toBeVisible();
    // Ohne Neuladen: Überschrift und Karte zeigen die neue Einordnung (früher in einordnung.spec.ts geprüft)
    await expect(frisch.getByRole("heading", { level: 1, name: "Enter bleibt" })).toBeVisible();
    await expect(karte.locator("dl")).toContainText("Frei");
    await expect(frisch).toHaveURL(new RegExp(`/dokumente/${ids[0]}$`));
  } finally {
    await frisch.close();
  }
});

test("nicht aus dem Eingang: „Einordnen“ ist die Hauptaktion", async ({ page }, info) => {
  const name = `weiter-archiv-${info.project.name}.txt`;
  await page.goto("/eingang");
  await page.getByTestId("upload").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  const id = (await page.getByRole("link", { name }).getAttribute("href"))!.split("/").pop()!;
  // Direkter Link in einem frischen Tab: keine gemerkte Liste des Eingangs
  const frisch = await page.context().newPage();
  try {
    await frisch.goto(`/dokumente/${id}`);
    const karte = einordnungsKarte(frisch);
    await expect(karte.getByRole("button", { name: "Einordnen", exact: true })).toBeVisible();
    await expect(karte.getByRole("button", { name: "Einordnen und weiter" })).toHaveCount(0);
  } finally {
    await frisch.close();
  }
});
