import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import nodemailer from "nodemailer";
import { begrenzt } from "./begrenzt.ts";
import { filterOeffnen } from "./liste.ts";

/* Umschlag einer Mail aus dem SMTP-Journal (e2e/server.ts, Port 3188): Bcc sieht der Inhaber, ein Mitarbeiter nicht */

const mailSection = (page: Page) =>
  page.locator("section", { has: page.getByRole("heading", { name: "E-Mail", exact: true }) });

/** Meldet sich mit einem neuen Token am Journal an; schickt je Aufruf dieselbe Mail und gibt ihr Dokument zurück */
async function journal(page: Page, name: string) {
  const token = await (await page.request.post("/api/tokens", { data: { name, recht: "schreiben" } })).json();
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port: Number(process.env.E2E_JOURNAL_PORT ?? 3188),
    ignoreTLS: true,
    auth: { user: "journal", pass: token.klartext },
  });
  const raw = [
    "From: Anna <anna@example.org>",
    "To: kunde@example.com",
    "Cc: Kollege <kollege@example.org>",
    `Subject: Angebot ${name}`,
    "Date: Tue, 03 Nov 2026 08:12:04 +0100",
    `Message-ID: <${name}@example.org>`,
    "",
    "Guten Tag, anbei das Angebot.",
    "",
  ].join("\r\n");
  return async (from: string, to: string[]) =>
    (await transport.sendMail({ envelope: { from, to }, raw })).response.split(" ").pop()!;
}

test("Cc sehen alle, Zustellungen mit Bcc sieht ein Mitarbeiter nicht", async ({ page, browser }, info) => {
  const project = info.project.name;
  const send = await journal(page, `journal-${project}`);
  const bcc = `sehr.vertrauliche.blindkopie.${project}@langer-name-einer-kanzlei.example.net`;
  const id = await send("anna@example.org", ["kunde@example.com", "kollege@example.org", bcc]);
  await send("", ["archiv@example.org"]);

  await page.goto(`/dokumente/${id}`);
  const mail = mailSection(page);
  await expect(mail).toContainText("Cckollege@example.org");
  await expect(mail.getByRole("heading", { name: "Zustellungen" })).toBeVisible();
  const deliveries = mail.getByRole("listitem").filter({ hasText: "Von" });
  await expect(deliveries).toHaveCount(2);
  await expect(deliveries.first()).toContainText(bcc);
  await expect(deliveries.last()).toContainText("ohne Absender (<>)");
  await expect(deliveries.last()).toContainText("archiv@example.org");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations, colorScheme).toEqual([]);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Gefunden wird die Mail auch über die Blindkopie, und die Oberfläche sagt es
  const found = (p: Page) => p.getByRole("link", { name: /\.eml/ });
  await page.goto(`/archiv?suche=${encodeURIComponent(`an:${bcc}`)}`);
  await expect(found(page)).toHaveCount(1);
  await filterOeffnen(page);
  await page.getByRole("button", { name: "Mail", exact: true }).click();
  await expect(page.getByText("die nur unter „Zustellungen“ stehen")).toBeVisible();

  const invitation = await (
    await page.request.post("/api/einladungen", {
      data: { rolle: "mitarbeiter", recht: "lesen", sichtbereich: { ohneOrdnung: true } },
    })
  ).json();
  const foreign = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const employee = await foreign.newPage();
  try {
    await employee.goto(invitation.pfad);
    await employee.getByLabel("E-Mail-Adresse").fill(`journal-${project}@example.org`);
    await employee.getByLabel("Passwort").fill("ein-langes-mitarbeiter-passwort");
    await begrenzt(employee, "/api/auth/sign-up/email", () =>
      employee.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(employee.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    const requests: string[] = [];
    employee.on("request", (r) => requests.push(new URL(r.url()).pathname));
    await employee.goto(`/dokumente/${id}`);
    await expect(mailSection(employee)).toContainText("kollege@example.org");
    await employee.waitForLoadState("networkidle");
    await expect(employee.getByText("Zustellungen")).toHaveCount(0);
    await expect(employee.getByText(bcc)).toHaveCount(0);
    // Die Oberfläche fragt gar nicht erst danach, und der Server lehnt es ab
    await employee.goto(`/archiv?suche=${encodeURIComponent(`an:${bcc}`)}`);
    await filterOeffnen(employee);
    await expect(employee.getByRole("button", { name: "Mail", exact: true })).toBeVisible();
    await employee.waitForLoadState("networkidle");
    await expect(found(employee)).toHaveCount(0);
    await employee.getByRole("button", { name: "Mail", exact: true }).click();
    await expect(employee.getByText("„An“ schließt Cc ein.")).toBeVisible();
    await expect(employee.getByText("Zustellungen")).toHaveCount(0);
    expect(requests).not.toContain(`/api/dokumente/${id}/zustellungen`);
    expect((await employee.request.get(`/api/dokumente/${id}/zustellungen`)).status()).toBe(403);
  } finally {
    await foreign.close();
  }
});

test("viele Empfänger bleiben scrollbar, ein Fehler beim Abruf ist zu sehen", async ({ page }, info) => {
  const send = await journal(page, `viele-${info.project.name}`);
  // Viele Empfänger: Die Liste bleibt niedrig und lässt sich mit der Tastatur scrollen
  const many = Array.from({ length: 200 }, (_, i) => `empfaenger-${i}@example.org`);
  const id = await send("anna@example.org", many);
  await page.goto(`/dokumente/${id}`);
  const mail = mailSection(page);
  const list = mail.getByRole("region", { name: "Zustellungen" });
  await expect(list).toContainText("empfaenger-199@example.org");
  expect((await list.boundingBox())!.height).toBeLessThanOrEqual(320);
  await list.focus();
  await page.keyboard.press("End");
  await expect.poll(() => list.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  const scrollable = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(scrollable.violations).toEqual([]);

  // Ein Fehler beim Abruf sieht nicht aus wie „keine Zustellungen“
  await page.route(`**/api/dokumente/${id}/zustellungen`, (route) =>
    route.fulfill({ status: 500, json: { fehler: "Datenbank nicht erreichbar" } }),
  );
  await page.reload();
  await expect(mail.getByRole("alert")).toHaveText(
    "Die Zustellungen ließen sich nicht laden: Datenbank nicht erreichbar",
  );
});
