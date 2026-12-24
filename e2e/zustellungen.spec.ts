import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import nodemailer from "nodemailer";
import { begrenzt } from "./begrenzt.ts";

/* Umschlag einer Mail aus dem SMTP-Journal (e2e/server.ts, Port 3188): Bcc sieht der Inhaber, ein Mitarbeiter nicht */

const mailSection = (page: Page) =>
  page.locator("section", { has: page.getByRole("heading", { name: "E-Mail", exact: true }) });

test("Cc sehen alle, Zustellungen mit Bcc sieht ein Mitarbeiter nicht", async ({ page, browser }, info) => {
  const project = info.project.name;
  const token = await (
    await page.request.post("/api/tokens", { data: { name: `journal-${project}`, recht: "schreiben" } })
  ).json();
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port: Number(process.env.E2E_JOURNAL_PORT ?? 3188),
    ignoreTLS: true,
    auth: { user: "journal", pass: token.klartext },
  });
  const bcc = `sehr.vertrauliche.blindkopie.${project}@langer-name-einer-kanzlei.example.net`;
  const raw = [
    "From: Anna <anna@example.org>",
    "To: kunde@example.com",
    "Cc: Kollege <kollege@example.org>",
    `Subject: Angebot ${project}`,
    "Date: Tue, 03 Nov 2026 08:12:04 +0100",
    `Message-ID: <angebot-${project}@example.org>`,
    "",
    "Guten Tag, anbei das Angebot.",
    "",
  ].join("\r\n");
  const { response } = await transport.sendMail({
    envelope: { from: "anna@example.org", to: ["kunde@example.com", "kollege@example.org", bcc] },
    raw,
  });
  await transport.sendMail({ envelope: { from: "", to: ["archiv@example.org"] }, raw });
  const id = response.split(" ").pop()!;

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
