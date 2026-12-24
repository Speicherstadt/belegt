import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import nodemailer from "nodemailer";
import { containedMail, journalReport, reportLines } from "../server/mail/test-journal-report.ts";
import { begrenzt } from "./begrenzt.ts";

/* Journalbericht von Exchange (nachgebaut): Seite der enthaltenen Mail, Blindkopien nur für den Inhaber */

const mailSection = (page: Page) =>
  page.locator("section", { has: page.getByRole("heading", { name: "E-Mail", exact: true }) });
const WCAG = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

test("ein Journalbericht zeigt die enthaltene Mail; ein Mitarbeiter bekommt den Bericht nicht", async ({
  page,
  browser,
}, info) => {
  const subject = `Angebot Exchange ${info.project.name}`;
  const token = await (
    await page.request.post("/api/tokens", { data: { name: `exchange-${info.project.name}`, recht: "schreiben" } })
  ).json();
  const { response } = await nodemailer
    .createTransport({
      host: "127.0.0.1",
      port: Number(process.env.E2E_JOURNAL_PORT ?? 3188),
      ignoreTLS: true,
      auth: { user: "exchange", pass: token.klartext },
    })
    .sendMail({
      envelope: { from: "exchange@example.org", to: ["journal@belegt.example"] },
      raw: journalReport(subject, reportLines(subject), [containedMail(subject)]),
    });
  const id = response.split(" ").pop()!;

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

  const invitation = await (
    await page.request.post("/api/einladungen", {
      data: { rolle: "mitarbeiter", recht: "lesen", sichtbereich: { ohneOrdnung: true } },
    })
  ).json();
  const foreign = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const employee = await foreign.newPage();
  try {
    await employee.goto(invitation.pfad);
    await employee.getByLabel("E-Mail-Adresse").fill(`exchange-${info.project.name}@example.org`);
    await employee.getByLabel("Passwort").fill("ein-langes-mitarbeiter-passwort");
    await begrenzt(employee, "/api/auth/sign-up/email", () =>
      employee.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(employee.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    await employee.goto(`/dokumente/${id}`);
    await expect(mailSection(employee)).toContainText("Grüße, das Angebot.");
    await expect(employee.getByText("geheim-bcc@example.net")).toHaveCount(0);
    await expect(employee.getByRole("link", { name: "Original herunterladen" })).toHaveCount(0);
    const download = employee.waitForEvent("download");
    await employee.getByRole("link", { name: "Enthaltene Mail herunterladen" }).first().click();
    expect((await download).suggestedFilename()).toBe(`${subject}.eml`);
  } finally {
    await foreign.close();
  }
});
