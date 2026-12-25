import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { filterOeffnen } from "./liste.ts";

const SEARCH = "Volltext in Dokumenten, Mails und Anhängen oder ASN";

const eml = (from: string, to: string, subject: string, attachment: boolean) =>
  Buffer.from(
    [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain; charset=utf-8",
      "",
      `Gruß an ${from} und ${to}`,
      ...(attachment
        ? ["--g", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="plan.txt"', "", subject]
        : []),
      "--g--",
      "",
    ].join("\r\n"),
  );

test("Mails nach Von, An und Anhang filtern, mit der Tastatur, als Kürzel und als gespeicherte Ansicht", async ({
  page,
}, info) => {
  const project = info.project.name;
  const from = `mueller@${project}.example`;
  const mails = [
    eml(from, "schmidt@example.com", `Bauplan ${project}`, true),
    eml(from, "schmidt@example.com", `Termin ${project}`, false),
    eml("weber@example.net", from, `Antwort ${project}`, true),
  ];
  for (const [i, buffer] of mails.entries()) {
    const datei = { name: `${i}.eml`, mimeType: "message/rfc822", buffer };
    expect((await page.request.post("/api/mails", { multipart: { datei } })).ok()).toBe(true);
  }
  const link = (subject: string) => page.getByRole("link", { name: `${subject} ${project}.eml` });
  const onlyPlan = async () => {
    await expect(link("Termin")).toHaveCount(0);
    await expect(link("Antwort")).toHaveCount(0);
    await expect(link("Bauplan")).toBeVisible();
  };

  await page.goto("/archiv");
  await expect(link("Antwort")).toBeVisible();
  await filterOeffnen(page);
  const button = page.getByRole("button", { name: /^Mail(:|$)/ });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "Von", exact: true })).toBeFocused();
  const panel = await page.getByRole("group", { name: "Mails nach Kopf filtern" }).boundingBox();
  expect(panel!.x).toBeGreaterThanOrEqual(0);
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.type(`mueller@${project}`);
  await page.keyboard.press("Tab");
  await page.keyboard.type("schmidt");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Mit Anhang" })).toBeChecked();
  await onlyPlan();
  await expect(page).toHaveURL(/mailFrom=mueller.*&mailTo=schmidt&mailAttachment=1/);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations, colorScheme).toEqual([]);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Mails nach Kopf filtern" })).toHaveCount(0);
  await expect(button).toBeFocused();

  // Als Ansicht speichern: nach dem Neuladen dieselben Treffer
  await page.getByRole("button", { name: "Ansicht speichern" }).click();
  await page.getByLabel("Name der Ansicht").fill(`Pläne ${project}`);
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: `Gespeicherte Ansicht: Pläne ${project}` })).toBeVisible();
  await page.reload();
  await onlyPlan();
  // Zugeklappt sagen die Marken, was gilt
  const filter = page.getByRole("button", { name: /^Filter 3 aktiv/ });
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  await expect(button).toHaveAccessibleName(`Mail: Von mueller@${project}, An schmidt, Mit Anhang`);

  const marken = page.getByRole("list", { name: "Aktive Filter" });
  await expect(marken.getByRole("listitem")).toHaveCount(3);
  await marken.getByRole("button", { name: "Filter Mail mit Anhang aufheben" }).click();
  await expect(link("Termin")).toBeVisible();
  await expect(marken.getByRole("button", { name: "Filter Mail an: schmidt aufheben" })).toBeFocused();
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(marken).toHaveCount(0);
  await expect(link("Antwort")).toBeVisible();
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeFocused();

  await page.getByRole("searchbox", { name: SEARCH }).fill(`von:mueller@${project} an:schmidt anhang:ja`);
  await onlyPlan();
});

test("zu viele Kürzel: Archiv und Suche oben sagen, wie viele gehen", async ({ page }) => {
  const viele = Array.from({ length: 11 }, (_, i) => `an:${i}@example.org`).join(" ");
  const meldung = "Höchstens 10 Angaben zu Mails je Suche (Kürzel und Filter zusammen). Nimm welche weg.";
  await page.goto("/archiv");
  await page.getByRole("searchbox", { name: SEARCH }).fill(viele);
  await expect(page.getByRole("alert")).toHaveText(meldung);
  await page.goto("/fristen");
  await page.getByRole("searchbox", { name: "Suche in allen Dokumenten" }).fill(viele);
  await expect(page.getByRole("list", { name: "Treffer" })).toContainText(meldung);
  await expect(page.getByText("Nichts gefunden")).toHaveCount(0);
});
