import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { begrenzt } from "./begrenzt.ts";
import { eintraege } from "./liste.ts";
import { menueOeffnen } from "./menue.ts";

test("der Inhaber lädt die Steuerberatung ein; sie liest, lädt aber nichts hoch", async ({ page, browser }, info) => {
  await page.goto("/zugaenge");
  await expect(page.getByRole("heading", { level: 1, name: "Zugänge" })).toBeVisible();
  await page.getByLabel("Rolle").selectOption("steuerberatung");
  await page.getByRole("button", { name: "Einladen" }).click();
  const link = await page.getByTestId("einmalwert").locator("code").textContent();
  expect(link).toMatch(/\/einladung\/[A-Za-z0-9_-]{40,}$/);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations).toEqual([]);

  const fremd = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const kanzlei = await fremd.newPage();
  try {
    await kanzlei.goto(link!);
    await expect(kanzlei.getByText("Du wurdest als Steuerberatung eingeladen")).toBeVisible();
    await kanzlei.getByLabel("E-Mail-Adresse").fill(`kanzlei-${info.project.name}@example.org`);
    await kanzlei.getByLabel("Passwort").fill("ein-langes-kanzlei-passwort");
    await begrenzt(kanzlei, "/api/auth/sign-up/email", () =>
      kanzlei.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(kanzlei.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    // Die Steuerberatung sieht die Startseite mit Löschanträgen und Quellen, lädt aber nichts hoch
    await expect(kanzlei.getByText("Offene Löschanträge")).toBeVisible();
    // Unter Quellen führt ein Satz zu den Regeln, die jetzt bei den Workflows stehen
    await kanzlei.goto("/quellen");
    await kanzlei.getByRole("link", { name: "Workflows › Vorschläge" }).click();
    await expect(kanzlei.getByRole("tab", { name: "Vorschläge" })).toHaveAttribute("aria-selected", "true");
    await expect(kanzlei.getByRole("heading", { name: "Regeln" })).toBeVisible();
    await kanzlei.goto("/eingang");
    await expect(kanzlei.getByRole("heading", { level: 1, name: "Eingang" })).toBeVisible();
    await expect(kanzlei.getByRole("button", { name: "Hochladen" })).toHaveCount(0);
    await expect(kanzlei.getByRole("link", { name: "Zugänge" })).toHaveCount(0);

    await kanzlei.goto(link!);
    await expect(kanzlei.getByText("Diese Einladung ist ungültig")).toBeVisible();
  } finally {
    await fremd.close();
  }

  await page.reload();
  await expect(page.getByText(`kanzlei-${info.project.name}@example.org`).first()).toBeVisible();
});

test("ein Prüfer sieht nur Archiv und Prüfung und nur Dokumente seines Zeitraums", async ({ page, browser }, info) => {
  const name = `pruefung-2001-${info.project.name}.pdf`;
  const hochgeladen = await page.request.post("/api/dokumente", {
    multipart: { datei: { name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% erfunden ${name}\n`) } },
  });
  const { id } = await hochgeladen.json();
  await page.request.post(`/api/dokumente/${id}/einordnung`, { data: { art: "beleg", entstanden: "2001-06-01" } });

  await page.goto("/zugaenge");
  await page.getByLabel("Rolle").selectOption("pruefer");
  await page.getByLabel("Von").fill("2001-01-01");
  await page.getByLabel("Bis").fill("2001-12-31");
  await page.getByRole("button", { name: "Einladen" }).click();
  const link = await page.getByTestId("einmalwert").locator("code").textContent();

  const fremd = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const pruefer = await fremd.newPage();
  try {
    await pruefer.goto(link!);
    await expect(pruefer.getByText("Freigegeben ist der Zeitraum 01.01.2001 bis 31.12.2001")).toBeVisible();
    await pruefer.getByLabel("E-Mail-Adresse").fill(`pruefer-${info.project.name}@example.org`);
    await pruefer.getByLabel("Passwort").fill("ein-langes-pruefer-passwort");
    await begrenzt(pruefer, "/api/auth/sign-up/email", () =>
      pruefer.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(pruefer.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    // Auf der Startseite nur Zahlen seines Zeitraums und die Kette, nichts zu Löschanträgen, Sperren und Quellen
    // Wer die Seite Workflows nicht sieht, bekommt auch keinen Verweis darauf
    await pruefer.goto("/quellen");
    await expect(pruefer.getByRole("heading", { level: 1, name: "Quellen" })).toBeVisible();
    await expect(pruefer.getByRole("link", { name: "Workflows › Vorschläge" })).toHaveCount(0);
    await pruefer.goto("/");
    const ueberblick = pruefer.getByRole("region", { name: "Überblick" });
    await expect(ueberblick).toContainText("Dokumente im Archiv");
    await expect(pruefer.getByText("Offene Löschanträge")).toHaveCount(0);
    await expect(pruefer.getByRole("heading", { name: "Quellen" })).toHaveCount(0);
    await expect(pruefer.getByRole("heading", { name: "Unveränderbarkeit" })).toBeVisible();

    await menueOeffnen(pruefer);
    const nav = pruefer.getByRole("navigation", { name: "Hauptnavigation" });
    await menueOeffnen(pruefer);
    await expect(nav.getByRole("link")).toHaveText(["Start", "Eingang", "Archiv", "Prüfung"]);

    await menueOeffnen(pruefer);
    await nav.getByRole("link", { name: "Archiv" }).click();
    await expect(pruefer.getByRole("link", { name })).toBeVisible();
    // Was andere Tests heute hochladen, liegt außerhalb von 2001; übrig bleibt nichts
    await expect(eintraege(pruefer).filter({ hasNotText: "pruefung-2001-" })).toHaveCount(0);

    await menueOeffnen(pruefer);
    await nav.getByRole("link", { name: "Prüfung" }).click();
    await expect(pruefer.getByText("Freigegeben für deinen Zugang: 01.01.2001 bis 31.12.2001.")).toBeVisible();
    await expect(pruefer.getByLabel("Von")).toHaveValue("2001-01-01");
  } finally {
    await fremd.close();
  }
});

test("ein Mitarbeiter sieht nur die Dokumente seines Sichtbereichs und bearbeitet sie", async ({
  page,
  browser,
}, info) => {
  const tagName = `Team-${info.project.name}`;
  const tag = await (await page.request.post("/api/tags", { data: { name: tagName } })).json();
  const hoch = async (name: string) =>
    (
      await (
        await page.request.post("/api/dokumente", {
          multipart: { datei: { name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${name}\n`) } },
        })
      ).json()
    ).id as string;
  const sichtbar = `team-plan-${info.project.name}.pdf`;
  const geheim = `geheim-${info.project.name}.pdf`;
  const sichtbarId = await hoch(sichtbar);
  const geheimId = await hoch(geheim);
  await page.request.post(`/api/dokumente/${sichtbarId}/ordnung`, { data: { tagsHinzu: [tag.id] } });

  await page.goto("/zugaenge");
  await page.getByLabel("Rolle").selectOption("mitarbeiter");
  await page.getByLabel("Recht").selectOption("bearbeiten");
  await page.getByRole("group", { name: "Tags", exact: true }).getByLabel(tagName).check();
  await expect(page.getByText(`Sieht Dokumente mit Tag „${tagName}“`)).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations, colorScheme).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Einladen" }).click();
  const link = await page.getByTestId("einmalwert").locator("code").textContent();

  const fremd = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const kollege = await fremd.newPage();
  try {
    await kollege.goto(link!);
    await expect(kollege.getByText("Du wurdest als Mitarbeiter eingeladen")).toBeVisible();
    await kollege.getByLabel("E-Mail-Adresse").fill(`mitarbeiter-${info.project.name}@example.org`);
    await kollege.getByLabel("Passwort").fill("ein-langes-mitarbeiter-passwort");
    await begrenzt(kollege, "/api/auth/sign-up/email", () =>
      kollege.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(kollege.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    await expect(kollege.getByText("Offene Löschanträge")).toHaveCount(0);
    // Nichts, was er nicht abrufen darf, und darum keine Fehlermeldung
    await expect(kollege.getByRole("heading", { name: "Unveränderbarkeit" })).toHaveCount(0);
    await expect(kollege.getByRole("alert")).toHaveCount(0);

    await menueOeffnen(kollege);
    const nav = kollege.getByRole("navigation", { name: "Hauptnavigation" });
    await menueOeffnen(kollege);
    await expect(nav.getByRole("link")).toHaveText(["Start", /^Eingang/, "Archiv"]);
    await menueOeffnen(kollege);
    await nav.getByRole("link", { name: "Archiv" }).click();
    await expect(kollege.getByRole("link", { name: sichtbar })).toBeVisible();
    await expect(kollege.getByRole("link", { name: geheim })).toHaveCount(0);
    // Was andere Tests hochladen, hat nicht seinen Tag; übrig bleibt sein Dokument
    await expect(eintraege(kollege)).toHaveCount(1);
    for (const colorScheme of ["light", "dark"] as const) {
      await kollege.emulateMedia({ colorScheme });
      const axe = await new AxeBuilder({ page: kollege })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(axe.violations, colorScheme).toEqual([]);
    }

    // Ein Dokument außerhalb, per Adresse aufgerufen: gibt es nicht
    await kollege.goto(`/dokumente/${geheimId}`);
    await expect(kollege.getByText("Dieses Dokument gibt es nicht.")).toBeVisible();
    // Sein Dokument darf er einordnen; Hochladen bietet ihm der Eingang an, Mails einlesen nicht
    await kollege.goto("/eingang");
    await expect(kollege.getByRole("button", { name: "Hochladen" })).toBeVisible();
    await expect(kollege.getByRole("button", { name: "Mails importieren" })).toHaveCount(0);
  } finally {
    await fremd.close();
  }

  // Der Inhaber sieht ihn mit Recht und Sichtbereich und entzieht den Zugang
  await page.reload();
  const konto = page
    .getByRole("region", { name: "Konten" })
    .getByRole("listitem")
    .filter({ hasText: `mitarbeiter-${info.project.name}@example.org` });
  await expect(konto).toContainText("Lesen und bearbeiten");
  await konto.getByRole("button", { name: `mitarbeiter-${info.project.name}@example.org: Zugang entziehen` }).click();
  await konto.getByRole("button", { name: /wirklich entziehen/ }).click();
  await expect(konto).toContainText("entzogen am");
});

test("ein Mitarbeiter sieht über seine Mailadresse nur die eigenen Mails", async ({ page, browser }, info) => {
  const email = `mails-${info.project.name}@example.org`;
  const send = (to: string, subject: string, head = "") =>
    page.request.post("/api/mails", {
      multipart: {
        datei: {
          name: "mail.eml",
          mimeType: "message/rfc822",
          buffer: Buffer.from(`From: chef@example.org\r\nTo: ${to}\r\nSubject: ${subject}\r\n${head}\r\nText\r\n`),
        },
      },
    });
  await send(email, `Eigene ${info.project.name}`);
  await send(email, `Blindkopie ${info.project.name}`, "Bcc: blind@example.net\r\n");
  await send(email, `Ohne Namen ${info.project.name}`, "Bcc: undisclosed-recipients:;\r\n");
  await send("tom@example.org", `Fremde ${info.project.name}`);

  await page.goto("/zugaenge");
  await page.getByLabel("Rolle").selectOption("mitarbeiter");
  const own = page.getByRole("group", { name: "Eigene Mails" });
  const invite = page.getByRole("button", { name: "Einladen" });
  await own.getByLabel("Nur diese Mails zeigen").check();
  await expect(own.getByRole("alert")).toHaveText("Trage mindestens eine Mailadresse ein.");
  await expect(invite).toBeDisabled();
  await expect(page.getByRole("group", { name: "Dokumenttypen" })).toHaveCount(0);
  await own.getByLabel("Mailadressen, eine je Zeile").fill("mails");
  await expect(own.getByRole("alert")).toHaveText("Keine Mailadresse: „mails“");
  await own.getByLabel("Mailadressen, eine je Zeile").fill("info@example.org");
  await expect(
    page.getByText("Sieht nur Mails von oder an „info@example.org“ mit ihren Anhängen", { exact: true }),
  ).toBeVisible();
  await invite.click();
  const link = await page.getByTestId("einmalwert").locator("code").textContent();

  const other = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const employee = await other.newPage();
  try {
    await employee.goto(link!);
    await employee.getByLabel("E-Mail-Adresse").fill(email);
    await employee.getByLabel("Passwort").fill("ein-langes-mitarbeiter-passwort");
    await begrenzt(employee, "/api/auth/sign-up/email", () =>
      employee.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(employee.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();
    // Die Adresse des Kontos gilt nicht von selbst
    await employee.goto("/archiv");
    await expect(employee.getByText(`Eigene ${info.project.name}`)).toHaveCount(0);

    await page.reload();
    const account = page.getByRole("region", { name: "Konten" }).getByRole("listitem").filter({ hasText: email });
    await account.getByRole("button", { name: `${email}: Sichtbereich ändern` }).click();
    await account.getByRole("button", { name: `${email} übernehmen` }).click();
    await expect(account.getByLabel("Mailadressen, eine je Zeile")).toHaveValue(`info@example.org\n${email}`);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(axe.violations, colorScheme).toEqual([]);
      // Nichts ragt über den Rand
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await account.getByRole("button", { name: "Speichern" }).click();
    await expect(account).toContainText(`„info@example.org“ oder „${email}“`);

    await employee.reload();
    await expect(employee.getByRole("link", { name: `Eigene ${info.project.name}` })).toBeVisible();
    await expect(eintraege(employee)).toHaveCount(3);

    // Das Original gibt es, nur nicht das mit einer Zeile Bcc
    const original = employee.getByRole("link", { name: "Original herunterladen" });
    await employee.getByRole("link", { name: `Eigene ${info.project.name}` }).click();
    const [download] = await Promise.all([employee.waitForEvent("download"), original.click()]);
    expect(await download.failure()).toBeNull();
    await employee.goto("/archiv");
    await employee.getByRole("link", { name: `Blindkopie ${info.project.name}` }).click();
    await original.click();
    await expect(employee.getByText("Das Original kann Blindkopien (BCC) nennen.")).toBeVisible();
    await expect(original).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test("eine zurückgezogene neue Einladung verschwindet von der Seite", async ({ page }) => {
  await page.goto("/zugaenge");
  await page.getByLabel("Rolle").selectOption("steuerberatung");
  await page.getByRole("button", { name: "Einladen" }).click();
  await expect(page.getByTestId("einmalwert")).toBeVisible();
  // Die neueste Einladung steht zuerst in der Liste
  await page.getByRole("button", { name: "Zurückziehen" }).first().click();
  await expect(page.getByTestId("einmalwert")).toHaveCount(0);
});

test("der Inhaber setzt ein Passwort zurück; die Person setzt mit dem Link ein neues und meldet sich an", async ({
  page,
  browser,
}, info) => {
  const email = `vergessen-${info.project.name}@example.org`;
  const { pfad } = await (await page.request.post("/api/einladungen", { data: { rolle: "steuerberatung" } })).json();
  const fremd = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: "de-DE" });
  const person = await fremd.newPage();
  try {
    await person.goto(pfad);
    await person.getByLabel("E-Mail-Adresse").fill(email);
    await person.getByLabel("Passwort").fill("ein-altes-passwort-1");
    await begrenzt(person, "/api/auth/sign-up/email", () =>
      person.getByRole("button", { name: "Konto anlegen" }).click(),
    );
    await expect(person.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();

    await page.goto("/zugaenge");
    await page.getByRole("button", { name: `Passwort zurücksetzen: ${email}` }).click();
    const dialog = page.getByRole("dialog", { name: `Passwort für ${email} zurücksetzen?` });
    await expect(dialog.getByText("Der zweite Faktor bleibt.")).toBeVisible();
    await dialog.getByRole("button", { name: "Link erstellen" }).click();
    await expect(page.getByText(`Link für ${email} erstellt`)).toBeVisible();
    const link = await page.getByTestId("einmalwert").locator("code").textContent();
    expect(link).toMatch(/\/passwort\/[A-Za-z0-9_-]{40,}$/);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations).toEqual([]);

    // Die Sitzung der Person endet; mit dem Link setzt sie ihr Passwort selbst
    const neu = await fremd.newPage();
    await neu.goto(link!);
    await neu.getByRole("button", { name: "Passwort speichern" }).click();
    await expect(neu.getByRole("alert")).toContainText("12 bis 128 Zeichen");
    await neu.getByLabel("Passwort").fill("ein-neues-passwort-2");
    await neu.getByRole("button", { name: "Passwort speichern" }).click();
    await expect(neu.getByRole("heading", { level: 1, name: "Passwort gespeichert" })).toBeFocused();
    await neu.getByRole("link", { name: "Zur Anmeldung" }).click();

    await neu.getByLabel("E-Mail-Adresse").fill(email);
    await neu.getByLabel("Passwort").fill("ein-neues-passwort-2");
    await begrenzt(neu, "/api/auth/sign-in/email", () =>
      neu.getByRole("button", { name: "Anmelden", exact: true }).click(),
    );
    await expect(neu.getByRole("heading", { level: 1, name: "Start" })).toBeVisible();

    // Zweimal geht der Link nicht
    await neu.goto(link!);
    await neu.getByLabel("Passwort").fill("noch-ein-passwort-3");
    await neu.getByRole("button", { name: "Passwort speichern" }).click();
    await expect(neu.getByRole("heading", { level: 1, name: "Das Passwort wurde nicht geändert." })).toBeVisible();
  } finally {
    await fremd.close();
  }
});
