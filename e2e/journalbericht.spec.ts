import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import nodemailer from "nodemailer";
import { containedMail, journalReport, reportLines } from "../server/mail/test-journal-report.ts";
import { begrenzt } from "./begrenzt.ts";

/* Journalbericht von Exchange (nachgebaut): Seite der enthaltenen Mail, Blindkopien nur für den Inhaber */

const mailSection = (page: Page) =>
  page.locator("section", { has: page.getByRole("heading", { name: "E-Mail", exact: true }) });
const WCAG = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

/** Schickt eine Mail an das Journal, das Berichte von Exchange auspackt, und gibt die ID des Dokuments zurück */
async function journaled(page: Page, name: string, raw: Buffer): Promise<string> {
  const token = await (await page.request.post("/api/tokens", { data: { name, recht: "schreiben" } })).json();
  const { response } = await nodemailer
    .createTransport({
      host: "127.0.0.1",
      port: Number(process.env.E2E_JOURNAL_PORT ?? 3188),
      ignoreTLS: true,
      auth: { user: "exchange", pass: token.klartext },
    })
    .sendMail({ envelope: { from: "exchange@example.org", to: ["journal@belegt.example"] }, raw });
  return response.split(" ").pop()!;
}

/** Ein neuer Mitarbeiter, der nur Dokumente ohne Einordnung sieht, angemeldet in einem eigenen Browser */
async function asEmployee(page: Page, browser: Browser, name: string, run: (employee: Page) => Promise<void>) {
  const invitation = await (
    await page.request.post("/api/einladungen", {
      data: { rolle: "mitarbeiter", recht: "lesen", sichtbereich: { ohneOrdnung: true } },
    })
  ).json();
  const foreign = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const employee = await foreign.newPage();
  try {
    await employee.goto(invitation.pfad);
    await employee.getByLabel("E-Mail-Adresse").fill(`${name}@example.org`);
    await employee.getByLabel("Passwort").fill("ein-langes-mitarbeiter-passwort");
    await begrenzt(employee, "/api/auth/sign-up/email", () =>
      employee.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(employee.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    await run(employee);
  } finally {
    await foreign.close();
  }
}

test("ein Journalbericht zeigt die enthaltene Mail; ein Mitarbeiter bekommt den Bericht nicht", async ({
  page,
  browser,
}, info) => {
  const subject = `Angebot Exchange ${info.project.name}`;
  const name = `exchange-${info.project.name}`;
  const id = await journaled(page, name, journalReport(subject, reportLines(subject), [containedMail(subject)]));

  await page.goto(`/dokumente/${id}`);
  const mail = mailSection(page);
  await expect(mail).toContainText("vertrieb@example.org");
  await expect(mail).toContainText("Grüße, das Angebot.");
  await expect(mail).toContainText("Das Original ist ein Journalbericht des Mailservers.");
  await expect(mail.getByRole("listitem").filter({ hasText: "laut Journalbericht" })).toContainText(
    "geheim-bcc@example.net",
  );
  await expect(page.getByRole("link", { name: "Original herunterladen" })).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations, colorScheme).toEqual([]);
  }

  await asEmployee(page, browser, name, async (employee) => {
    await employee.goto(`/dokumente/${id}`);
    await expect(mailSection(employee)).toContainText("Grüße, das Angebot.");
    await expect(employee.getByText("geheim-bcc@example.net")).toHaveCount(0);
    await expect(employee.getByRole("link", { name: "Original herunterladen" })).toHaveCount(0);
    const download = employee.waitForEvent("download");
    await employee.getByRole("link", { name: "Enthaltene Mail herunterladen" }).first().click();
    expect((await download).suggestedFilename()).toBe(`${subject}.eml`);
  });
});

test("in den Kacheln lädt ein Mitarbeiter die enthaltene Mail; einen nicht lesbaren Bericht bekommt er nicht", async ({
  page,
  browser,
}, info) => {
  const name = `kachel-${info.project.name}`;
  const [good, bad] = [`Kachel Bericht ${info.project.name}`, `Kachel unlesbar ${info.project.name}`];
  const id = await journaled(page, name, journalReport(good, reportLines(good), [containedMail(good)]));
  // Ohne Absender im Textteil nicht lesbar
  const unreadable = await journaled(
    page,
    `${name}-2`,
    journalReport(bad, ["To: b@example.org"], [containedMail(bad)]),
  );

  await asEmployee(page, browser, name, async (employee) => {
    // Bis die Angaben der Mail da sind, gibt es keinen Link
    const gate = Promise.withResolvers<void>();
    await employee.route(`**/api/dokumente/${id}/mail`, async (route) => {
      await gate.promise;
      await route.continue();
    });
    await employee.goto("/archiv");
    await employee.getByRole("button", { name: "Kacheln", exact: true }).click();
    const tile = (text: string) => employee.getByRole("listitem").filter({ hasText: text });
    const link = tile(good).getByRole("link", { name: "Herunterladen" });
    await expect(tile(good)).toBeVisible();
    await expect(link).toHaveCount(0);
    gate.resolve();
    await expect(link).toHaveAttribute("href", `/api/dokumente/${id}/enthaltene-mail`);
    const download = employee.waitForEvent("download");
    await link.click();
    expect((await download).suggestedFilename()).toBe(`${good}.eml`);
    await expect(tile(bad)).toBeVisible();
    await expect(tile(bad).getByRole("link", { name: "Herunterladen" })).toHaveCount(0);
    // Ohne den Knopf bleibt keine leere Spalte: „Öffnen“ ist so breit wie die Leiste
    const width = async (locator: Locator) => (await locator.boundingBox())!.width;
    const open = tile(bad).getByRole("link", { name: "Öffnen" });
    await expect.poll(async () => (await width(open)) / (await width(open.locator("..")))).toBeGreaterThan(0.95);

    await employee.goto(`/dokumente/${unreadable}`);
    await expect(mailSection(employee)).toContainText("Frag den Inhaber des Archivs");
    await expect(employee.getByRole("link", { name: "Original herunterladen" })).toHaveCount(0);
  });
});

test("kommen die Angaben einer Mail nicht, sagt die Seite das, statt den Download still wegzulassen", async ({
  page,
  browser,
}, info) => {
  const [name, subject] = [`fehler-${info.project.name}`, `Fehler Bericht ${info.project.name}`];
  const id = await journaled(page, name, journalReport(subject, reportLines(subject), [containedMail(subject)]));
  await asEmployee(page, browser, name, async (employee) => {
    await employee.route(`**/api/dokumente/${id}/mail`, (route) => route.abort());
    await employee.goto("/archiv");
    await employee.getByRole("button", { name: "Kacheln", exact: true }).click();
    await expect(employee.getByRole("listitem").filter({ hasText: subject })).toContainText(
      "Download gerade nicht möglich",
    );
    await employee.goto(`/dokumente/${id}`);
    await expect(employee.getByText("Download gerade nicht möglich")).toBeVisible();
    await expect(employee.getByText("Die Angaben der Mail ließen sich nicht laden")).toBeVisible();
    expect((await new AxeBuilder({ page: employee }).withTags(WCAG).analyze()).violations).toEqual([]);
  });
});
