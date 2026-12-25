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
  const message = employee.getByRole("status").filter({ hasText: "aufgenommen" });
  await expect(message).toContainText("1 Dokument aufgenommen");
  await expect(message).toContainText("„alt.ost“ ist nicht im Archiv");
  await noViolations(employee);
  if (process.env.E2E_BILDER) await employee.screenshot({ path: `${process.env.E2E_BILDER}/ablegen-${project}.png` });
  await context.close();
});
