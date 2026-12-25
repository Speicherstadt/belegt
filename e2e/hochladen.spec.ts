import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { begrenzt } from "./begrenzt.ts";

/** Dateien auf die Seite ziehen und ablegen, wie aus dem Dateimanager */
const drop = (page: Page, files: { name: string; content: string }[]) =>
  page.evaluate((list) => {
    const data = new DataTransfer();
    for (const f of list) data.items.add(new File([f.content], f.name));
    window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: data, bubbles: true, cancelable: true }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  }, files);

const inInbox = async (page: Page) =>
  ((await (await page.request.get("/api/dokumente?limit=200")).json()) as { dateiname: string }[]).map(
    (d) => d.dateiname,
  );

async function noViolations(page: Page) {
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations).toEqual([]);
}

test("mehrere Dateien: Eine abgelehnte steht mit Grund da, die übrigen kommen an", async ({ page, browser }, info) => {
  const project = info.project.name;
  const tag = await (await page.request.post("/api/tags", { data: { name: `Hochladen ${project}` } })).json();
  await page.goto("/zugaenge");
  await page.getByLabel("Rolle").selectOption("mitarbeiter");
  await page.getByLabel("Recht").selectOption("bearbeiten");
  await page.getByRole("group", { name: "Tags", exact: true }).getByLabel(tag.name).check();
  await page.getByRole("button", { name: "Einladen" }).click();
  const link = await page.getByTestId("einmalwert").locator("code").textContent();
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const employee = await context.newPage();
  await employee.goto(link!);
  await employee.getByLabel("E-Mail-Adresse").fill(`hochladen-${project}@example.org`);
  await employee.getByLabel("Passwort").fill("ein-langes-mitarbeiter-passwort");
  await begrenzt(employee, "/api/auth/sign-up/email", () =>
    employee.getByRole("button", { name: "Konto anlegen" }).click(),
  );
  await expect(employee.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();

  await employee.goto("/eingang");
  const file = (name: string, content = `${name} ${project}`) => ({
    name,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(content),
  });
  const pst = "!BDN\u0000\u0001Postfach";
  await employee
    .getByTestId("upload")
    .setInputFiles([file(`vorher-${project}.txt`), file("postfach.pst", pst), file(`nachher-${project}.txt`)]);
  const failures = employee.getByRole("alert");
  await expect(failures).toContainText("„postfach.pst“ ist nicht im Archiv: Ganze Mailarchive (PST, OST, MBOX)");
  await expect(employee.getByRole("link", { name: `nachher-${project}.txt` })).toBeVisible();
  expect((await inInbox(employee)).sort()).toEqual([`nachher-${project}.txt`, `vorher-${project}.txt`]);
  await noViolations(employee);
  if (process.env.E2E_BILDER) await employee.screenshot({ path: `${process.env.E2E_BILDER}/eingang-${project}.png` });

  await drop(employee, [
    { name: "alt.ost", content: pst },
    { name: `gezogen-${project}.txt`, content: `gezogen ${project}` },
  ]);
  const message = employee.getByRole("region", { name: "Hochladen" });
  await expect(message).toContainText("1 Dokument aufgenommen");
  await expect(message).toContainText("„alt.ost“ ist nicht im Archiv");
  await noViolations(employee);
  if (process.env.E2E_BILDER) await employee.screenshot({ path: `${process.env.E2E_BILDER}/ablegen-${project}.png` });
  await context.close();
});

test("zweimal kurz nacheinander ablegen: nacheinander hochgeladen, jede Meldung bleibt bis zum Schließen", async ({
  page,
}) => {
  await page.goto("/eingang");
  await expect(page.getByTestId("upload")).toBeAttached();
  const running = { now: 0, most: 0 };
  const release = Promise.withResolvers<void>();
  const first = { done: false };
  await page.route("**/api/dokumente", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    running.now += 1;
    running.most = Math.max(running.most, running.now);
    // Die erste Datei läuft durch, die übrigen warten, bis auch die zweite Ablage da ist
    if (first.done) await release.promise;
    first.done = true;
    running.now -= 1;
    const bad = route.request().postData()?.includes("schlecht.bin");
    return route.fulfill({
      status: bad ? 413 : 201,
      contentType: "application/json",
      body: JSON.stringify(bad ? { fehler: "Datei zu groß" } : { id: "x" }),
    });
  });
  const message = page.getByRole("region", { name: "Hochladen" });
  await drop(page, [
    { name: "schlecht.bin", content: "a" },
    { name: "eins.txt", content: "b" },
  ]);
  await expect(message).toContainText("Lädt hoch: 1 von 2");
  await drop(page, [{ name: "zwei.txt", content: "c" }]);
  await expect(message).toContainText("Lädt hoch: 1 von 3");
  release.resolve();
  await expect(message.getByRole("status")).toHaveText("2 Dokumente aufgenommen");
  await expect(message.getByRole("alert")).toHaveText("„schlecht.bin“ ist nicht im Archiv: Datei zu groß");
  expect(running.most).toBe(1);
  await message.getByRole("button", { name: "Schließen" }).click();
  await expect(message).toHaveCount(0);
});
