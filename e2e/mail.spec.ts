import AxeBuilder from "@axe-core/playwright";
import { expect, type Route, test } from "@playwright/test";
import { POSTFACH_UNTERBROCHEN, postfachAusfuellen } from "./postfach-zugang.ts";

function rechnungsmail(projekt: string): Buffer {
  const pdf = Buffer.from(`%PDF-1.7\n% Rechnung ${projekt}\n`).toString("base64");
  return Buffer.from(
    [
      "From: Telekom <rechnung@telekom.de>",
      "To: anna@example.org",
      `Subject: Ihre Rechnung ${projekt}`,
      "Date: Tue, 03 Nov 2026 08:12:04 +0100",
      `Message-ID: <rechnung-${projekt}@telekom.de>`,
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Guten Tag, anbei die Rechnung.",
      "--g",
      'Content-Type: application/pdf; name="Rechnung.pdf"',
      'Content-Disposition: attachment; filename="Rechnung.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      pdf,
      "--g--",
      "",
    ].join("\r\n"),
  );
}

test("Regel anlegen, Mail mit Anhang importieren, Vorschlag übernehmen", async ({ page }, info) => {
  await page.goto("/workflows?bereich=vorschlaege");
  const regeln = page.locator("section", { has: page.getByRole("heading", { name: "Regeln" }) });
  await regeln.getByRole("button", { name: "+ Regel anlegen" }).click();
  await regeln.getByLabel("Name").fill(`Telekom ${info.project.name}`);
  await regeln.getByLabel("Domain").fill("telekom.de");
  await regeln.getByLabel("Anhangstyp").fill("application/pdf");
  await regeln.getByLabel("Dann").selectOption("beleg");
  await regeln.getByRole("button", { name: "Regel anlegen" }).click();
  await expect(regeln.getByRole("listitem").filter({ hasText: `Telekom ${info.project.name}` })).toContainText("aktiv");
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations,
  ).toEqual([]);

  await page.goto("/eingang");
  await page
    .getByTestId("mail-import")
    .setInputFiles({ name: "rechnung.eml", mimeType: "message/rfc822", buffer: rechnungsmail(info.project.name) });
  await expect(page.getByRole("status")).toHaveText("1 neu, 0 schon vorhanden");
  await page.getByRole("link", { name: `Ihre Rechnung ${info.project.name}.eml` }).click();

  const mail = page.locator("section", { has: page.getByRole("heading", { name: "E-Mail" }) });
  await expect(mail).toContainText("rechnung@telekom.de");
  await expect(mail).toContainText("Guten Tag, anbei die Rechnung.");
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await expect(einordnung).toContainText(`Vorschlag: Buchungsbelege (Regel „Telekom`);
  await einordnung.getByLabel("Art").selectOption("frei");
  await einordnung.getByRole("button", { name: "Übernehmen" }).click();
  await expect(einordnung.getByLabel("Art")).toHaveValue("beleg");
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations,
  ).toEqual([]);

  await mail.getByRole("link", { name: "Rechnung.pdf" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rechnung.pdf" })).toBeVisible();
  await expect(page.getByText("Anhang der Mail")).toBeVisible();

  await page.goto("/eingang");
  await page
    .getByTestId("mail-import")
    .setInputFiles({ name: "rechnung.eml", mimeType: "message/rfc822", buffer: rechnungsmail(info.project.name) });
  await expect(page.getByRole("status")).toHaveText("0 neu, 1 schon vorhanden");
});

test("Mails importieren: Nach einer gescheiterten Datei kommen die übrigen dran", async ({ page }) => {
  await page.route("**/api/mails", (route) =>
    route.request().postData()?.includes("kaputt.eml")
      ? route.fulfill({ status: 413, json: { fehler: "Datei zu groß" } })
      : route.fulfill({ status: 201, json: { neu: ["1"], doppelt: [], anhaengeVorhanden: 0 } }),
  );
  await page.goto("/eingang");
  const file = (name: string) => ({ name, mimeType: "message/rfc822", buffer: Buffer.from(name) });
  await page.getByTestId("mail-import").setInputFiles([file("kaputt.eml"), file("gut.eml")]);
  await expect(page.getByRole("status")).toHaveText("1 neu, 0 schon vorhanden");
  await expect(page.getByRole("alert")).toHaveText("Import von „kaputt.eml“ fehlgeschlagen: Datei zu groß");
});

test("ein abgebrochener Import einer Outlook-Datei sagt, dass Mails fehlen", async ({ page }) => {
  await page.route("**/api/mails", (route) =>
    route.fulfill({
      status: 201,
      json: { neu: ["1", "2"], doppelt: [], anhaengeVorhanden: 0, pst: "3", unvollstaendig: true },
    }),
  );
  await page.goto("/eingang");
  await page
    .getByTestId("mail-import")
    .setInputFiles({ name: "postfach.pst", mimeType: "application/octet-stream", buffer: Buffer.from("!BDN") });
  await expect(page.getByRole("status")).toHaveText(
    "2 neu, 0 schon vorhanden Der Import ist unvollständig: Eine Outlook-Datei ließ sich nicht bis zum Ende lesen. Die Mails bis dahin sind archiviert, die übrigen stehen nur im Original der Datei.",
  );
});

test("eine Mail ohne Text verweist auf das Original", async ({ page }, info) => {
  const buffer = Buffer.from(`From: anna@example.org\r\nSubject: Ohne Text ${info.project.name}\r\n\r\n`);
  const datei = { name: "leer.eml", mimeType: "message/rfc822", buffer };
  const { neu } = await (await page.request.post("/api/mails", { multipart: { datei } })).json();
  await page.goto(`/dokumente/${neu[0]}`);
  await expect(page.getByText("Diese Mail hat keinen lesbaren Text. Die ganze Mail steht im Original.")).toBeVisible();
});

test("Regel ohne Art: schlägt Tag und zwei Feldwerte vor, die Einordnung bleibt offen", async ({ page }, info) => {
  const projekt = info.project.name;
  const r = page.request;
  const tag = `Reise ${projekt}`;
  await r.post("/api/tags", { data: { name: tag } });
  await r.post("/api/felder", { data: { name: `Ort ${projekt}`, typ: "text" } });
  await r.post("/api/felder", { data: { name: `Kilometer ${projekt}`, typ: "zahl" } });

  await page.goto("/workflows?bereich=vorschlaege");
  const regeln = page.locator("section", { has: page.getByRole("heading", { name: "Regeln" }) });
  await regeln.getByRole("button", { name: "+ Regel anlegen" }).click();
  await regeln.getByLabel("Name").fill(`Bahn ${projekt}`);
  await regeln.getByLabel("Domain").fill(`bahn-${projekt}.example`);
  await regeln.getByLabel("Dann").selectOption("");
  await regeln.getByLabel(tag).check();
  await regeln.getByRole("button", { name: "Feld hinzufügen" }).click();
  await regeln.getByRole("combobox", { name: "Feld 1", exact: true }).selectOption({ label: `Ort ${projekt}` });
  await regeln.getByLabel("Wert 1").fill("Berlin");
  await regeln.getByRole("button", { name: "Feld hinzufügen" }).click();
  await regeln.getByRole("combobox", { name: "Feld 2", exact: true }).selectOption({ label: `Kilometer ${projekt}` });
  await regeln.getByLabel("Wert 2").fill("600");
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations,
  ).toEqual([]);
  await regeln.getByRole("button", { name: "Regel anlegen" }).click();
  await expect(regeln.getByRole("listitem").filter({ hasText: `Bahn ${projekt}` })).toContainText(
    "Keine Art, nur Tags und Felder",
  );

  await page.goto("/eingang");
  const eml = [
    `From: Bahn <ticket@bahn-${projekt}.example>`,
    "To: anna@example.org",
    `Subject: Ihr Ticket ${projekt}`,
    `Message-ID: <ticket-${projekt}@bahn.example>`,
    "",
    "Gute Reise.",
    "",
  ].join("\r\n");
  await page
    .getByTestId("mail-import")
    .setInputFiles({ name: "ticket.eml", mimeType: "message/rfc822", buffer: Buffer.from(eml) });
  await page.getByRole("link", { name: `Ihr Ticket ${projekt}.eml` }).click();
  const einordnung = page.locator("section", { has: page.getByRole("heading", { name: "Einordnung" }) });
  await expect(einordnung).toContainText(`Vorschlag: nur Tags und Felder, keine Art (Regel „Bahn ${projekt}“)`);
  await einordnung.getByLabel("Art").selectOption("frei");
  await einordnung.getByRole("button", { name: "Übernehmen" }).click();
  const ordnung = page.locator("section", { has: page.getByRole("heading", { name: "Tags und Felder", exact: true }) });
  await expect(ordnung.getByRole("button", { name: `Tag ${tag} entfernen` })).toBeVisible();
  await expect(ordnung.getByRole("textbox", { name: `Ort ${projekt}`, exact: true })).toHaveValue("Berlin");
  await expect(ordnung.getByRole("textbox", { name: `Kilometer ${projekt}`, exact: true })).toHaveValue("600");
  // Die Art bleibt, wie sie war, und das Dokument im Eingang
  await expect(einordnung.getByLabel("Art")).toHaveValue("frei");
  await expect(einordnung).toContainText("Noch nicht eingeordnet");
});

test("ein Postfach hinzufügen; ein Abruf gegen einen nicht erreichbaren Server zeigt den Fehler", async ({
  page,
}, info) => {
  await page.goto("/quellen");
  const postfaecher = page.locator("section", { has: page.getByRole("heading", { name: "Postfächer" }) });
  await postfachAusfuellen(postfaecher, {
    name: `rechnung-${info.project.name}`,
    benutzer: `${POSTFACH_UNTERBROCHEN}-${info.project.name}@example.org`,
  });
  await postfaecher.getByRole("button", { name: "Postfach anlegen" }).click();
  await expect(postfaecher.getByRole("status").filter({ hasText: "Erster Abruf läuft" })).toBeVisible();
  const eintrag = postfaecher.getByRole("listitem").filter({ hasText: `rechnung-${info.project.name}` });
  // Der erste Abruf startet von selbst; der Benutzer „unterbrochen“ kam nur bei der Prüfung hinein, also scheitert er
  await expect(eintrag).toContainText("Fehler:");
  await eintrag.getByRole("button", { name: "Jetzt abrufen" }).click();
  await expect(eintrag).toContainText("Fehler:");
  await expect(page.getByText("geheim-im-test")).toHaveCount(0);
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations,
  ).toEqual([]);
});

test("ein Gmail-Postfach über OAuth verbinden", async ({ page }) => {
  // Playwright fängt Weiterleitungen nicht ab: Den Start holt der Test selbst, nimmt Cookie und state aus der Antwort
  // von Belegt und schickt den Browser statt zur Anmeldeseite von Google gleich mit einem Code zurück
  // Nur einmal abfangen: Solange eine Route gilt, lädt der Browser alles ohne Cache, auch die Seite nach der Rückkehr
  const abfangen = async (route: Route) => {
    const antwort = await route.fetch({ maxRedirects: 0 });
    const ziel = new URL(antwort.headers().location!);
    expect(ziel.origin).toBe("https://accounts.google.com");
    expect(ziel.searchParams.get("code_challenge_method")).toBe("S256");
    await route.fulfill({
      status: 302,
      headers: {
        location: `/api/oauth/rueckkehr?code=e2e&state=${ziel.searchParams.get("state")}`,
        "set-cookie": antwort.headers()["set-cookie"]!,
      },
    });
  };
  await page.route("**/api/oauth/google/start**", abfangen, { times: 1 });
  await page.goto("/quellen");
  const postfaecher = page.locator("section", { has: page.getByRole("heading", { name: "Postfächer" }) });
  await postfaecher.getByRole("button", { name: "Postfach hinzufügen", exact: true }).click();
  await expect(postfaecher.getByText("Ordner: INBOX")).toBeVisible();
  await postfaecher.getByRole("button", { name: "Ändern" }).click();
  await postfaecher.getByLabel("Ordner").first().fill("Belege");
  await page.getByRole("link", { name: "Mit Google verbinden" }).click();
  // Die Rückkehr lädt die App ganz neu, beim Entwicklungsserver von Vite sind das rund 1600 Module. waitForURL wartet
  // auf das Laden; toHaveURL gilt schon mit der Adresse, dann müsste die Frist der Meldung für beides reichen
  await page.waitForURL(/\/quellen\?oauth=verbunden$/);
  const erfolg = page.getByRole("status").filter({ hasText: "Postfach verbunden." });
  await expect(erfolg).toContainText("Erster Abruf läuft, neue Mails erscheinen im Eingang.");
  await expect(erfolg.getByRole("link", { name: "Zum Eingang" })).toHaveAttribute("href", "/eingang");
  await expect(
    page.getByText(/IMAP \(Google\) · anna@gmail\.example@\s*imap\.gmail\.com:993\/Belege/).first(),
  ).toBeVisible();
});
