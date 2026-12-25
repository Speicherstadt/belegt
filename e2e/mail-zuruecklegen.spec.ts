import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { POSTFACH_HOST, POSTFACH_PASSWORT } from "./postfach-zugang.ts";

/* Archivierte Mail ins Postfach zurücklegen: nachgebautes Postfach, Dialog hell und dunkel, auf Desktop und Handy */

const WCAG = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

async function expectAccessible(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations, colorScheme).toEqual([]);
  }
}

/** Legt ein Postfach und eine Mail an ihn an und gibt die ID des Dokuments zurück */
async function prepare(page: Page, user: string, subject: string, bcc?: string): Promise<string> {
  const mailbox = await page.request.post("/api/quellen", {
    data: { name: user, host: POSTFACH_HOST, port: 1, tls: false, benutzer: user, passwort: POSTFACH_PASSWORT },
  });
  expect(mailbox.status()).toBe(201);
  const raw = [
    "From: Kunde <kunde@example.com>",
    `To: ${user}`,
    ...(bcc ? [`Bcc: ${bcc}`] : []),
    `Subject: ${subject}`,
    "Date: Tue, 03 Nov 2026 08:12:04 +0100",
    `Message-ID: <${subject.replace(/\W/g, "")}@example.com>`,
    "",
    "Die Mail, die jemand versehentlich gelöscht hat.",
  ].join("\r\n");
  const res = await page.request.post("/api/mails", {
    multipart: { datei: { name: "mail.eml", mimeType: "message/rfc822", buffer: Buffer.from(raw) } },
  });
  return ((await res.json()) as { neu: string[] }).neu[0]!;
}

test("Mail ins Postfach zurücklegen, einmal, mit Eintrag im Verlauf", async ({ page }, info) => {
  const user = `zurueck-${info.project.name}@example.org`;
  const id = await prepare(page, user, `Versehentlich gelöscht ${info.project.name}`);
  await page.goto(`/dokumente/${id}`);
  const open = page.getByRole("button", { name: "Ins Postfach zurücklegen" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Mail ins Postfach zurücklegen" });
  await expect(dialog).toContainText("verschickt nichts");
  // Vorgewählt ist das Postfach, an das die Mail ging, und der eigene Ordner; der Posteingang steht zur Wahl
  await expect(dialog.getByLabel("Postfach").locator("option:checked")).toHaveText(user);
  await expect(dialog.getByLabel("Ordner").locator("option:checked")).toContainText("Aus dem Archiv");
  await expect(dialog.getByLabel("Ordner").getByRole("option", { name: "INBOX" })).toBeAttached();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Zurücklegen" }).click();
  await expect(dialog.getByRole("status")).toContainText(
    `Die Mail liegt jetzt in „Aus dem Archiv“ im Postfach ${user}.`,
  );
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();

  await open.click();
  await dialog.getByRole("button", { name: "Zurücklegen" }).click();
  await expect(dialog.getByRole("status")).toContainText("Belegt hat keine zweite abgelegt");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("tab", { name: "Verlauf" }).click();
  await expect(page.getByText(`Ins Postfach zurückgelegt: ${user}, Aus dem Archiv`)).toHaveCount(1);
});

test("Ein Ordner, aus dem Belegt löscht, ist als Ziel gesperrt, mit dem Grund im Dialog", async ({ page }, info) => {
  const user = `gesperrt-ziel-${info.project.name}@example.org`;
  const id = await prepare(page, user, `Gesperrtes Ziel ${info.project.name}`);
  const sources = (await (await page.request.get("/api/quellen")).json()) as { id: string; benutzer: string }[];
  const source = sources.find((q) => q.benutzer === user)!;
  const action = await page.request.post(`/api/quellen/${source.id}/aktion`, {
    data: { aktion: "loeschen", loeschenBestaetigt: true },
  });
  expect(action.status()).toBe(200);
  await page.goto(`/dokumente/${id}`);
  await page.getByRole("button", { name: "Ins Postfach zurücklegen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Ordner").selectOption({ label: "INBOX" });
  await dialog.getByRole("button", { name: "Zurücklegen" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Aus „INBOX“ löscht oder verschiebt Belegt");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toHaveCount(0);
});

test("Nennt das Original Blindkopien, warnt der Dialog und verlangt eine Bestätigung", async ({ page }, info) => {
  const user = `blindkopie-${info.project.name}@example.org`;
  const id = await prepare(page, user, `Mit Blindkopie ${info.project.name}`, "geheim@example.org");
  await page.goto(`/dokumente/${id}`);
  await page.getByRole("button", { name: "Ins Postfach zurücklegen" }).click();
  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: "Zurücklegen" });
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("Achtung, Blindkopien (BCC)");
  await expectAccessible(page);
  // Ohne Häkchen geht nichts weiter
  await submit.click();
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "Mir ist das bewusst" }).check();
  await submit.click();
  await expect(dialog.getByRole("status")).toContainText("Die Mail liegt jetzt in „Aus dem Archiv“");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});
