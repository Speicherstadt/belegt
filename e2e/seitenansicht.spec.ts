import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { passwortPdf } from "../server/test-pdf.ts";

/*
 * Die Vorschau eines PDFs: Seitenbilder mit markierbarem Text statt der PDF-Anzeige des Browsers
 * (docs/dokument.md#vorschau). Jeder Test läuft am Desktop und am Handy; axe prüft hell und dunkel.
 */

async function axeHellUndDunkel(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations, colorScheme).toEqual([]);
  }
}

/** Ein echtes PDF mit einer Zeile je Seite; jedes eine eigene Datei, denn dieselbe nimmt Belegt nur einmal auf */
async function pdf(text: string, seiten: number) {
  const doc = await PDFDocument.create();
  doc.setSubject(randomUUID());
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= seiten; i++)
    doc.addPage([595, 842]).drawText(`${text} Blatt ${i}`, { x: 50, y: 700, size: 24, font });
  return Buffer.from(await doc.save());
}

/** Was ein Test hochgeladen hat; danach abgelegt, damit es den Eingang der Tests danach nicht füllt */
const hochgeladen: string[] = [];
test.afterEach(async ({ page }) => {
  const ids = hochgeladen.splice(0);
  if (!ids.length) return;
  const sammeln = await page.request.post("/api/dokumente/sammeln", {
    data: { ids, einordnung: { art: "frei", entstanden: "eingang", nurOffene: true } },
  });
  expect(sammeln.ok()).toBe(true);
});

async function hochladen(page: Page, name: string, buffer: Buffer) {
  await page.goto("/archiv");
  await page.getByTestId("upload").setInputFiles({ name, mimeType: "application/pdf", buffer });
  const link = page.getByRole("link", { name, exact: true });
  await expect(link).toBeVisible();
  hochgeladen.push((await link.getAttribute("href"))!.split("/").pop()!);
  return link;
}

/** Das Bild ist geladen und hat Pixel, nicht nur einen Rahmen */
const geladen = (bild: Locator) =>
  expect.poll(() => bild.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

test("ein PDF erscheint als Seitenbilder mit Text zum Markieren und Kopieren, ohne Frame", async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const name = `seiten-${info.project.name}.pdf`;
  await (await hochladen(page, name, await pdf("Musterrechnung", 6))).click();
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const seiten = vorschau.getByRole("region", { name: "Seiten des Dokuments" });
  await expect(seiten).toBeVisible();
  // Das PDF selbst erreicht den Browser nicht mehr: kein Frame, kein eingebettetes Objekt
  await expect(page.locator("iframe, embed, object")).toHaveCount(0);

  const erste = seiten.getByRole("img", { name: "Seite 1 von 6" });
  await geladen(erste);
  expect(await erste.getAttribute("src")).toMatch(/\/api\/dokumente\/[0-9a-f-]+\/seiten\/1\?breite=900$/);
  expect(await erste.getAttribute("srcset")).toContain("breite=1800 1800w");

  // Der Text liegt als Ebene über dem Bild, Wort für Wort an seiner Stelle
  const blatt = seiten.getByTestId("pdf-seite").first();
  const wort = blatt.locator(".pdf-text-word", { hasText: "Musterrechnung" });
  await expect(wort).toBeVisible();
  const [bildKasten, wortKasten] = [await erste.boundingBox(), await wort.boundingBox()];
  // drawText bei x 50 von 595 pt, Grundlinie 700 von 842 pt von unten: links oben auf dem Blatt
  expect((wortKasten!.x - bildKasten!.x) / bildKasten!.width).toBeCloseTo(50 / 595, 1);
  expect((wortKasten!.y - bildKasten!.y) / bildKasten!.height).toBeLessThan(0.2);

  // Markieren und kopieren wie bei echtem Text
  await wort.dblclick();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim())).toBe("Musterrechnung");
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("Musterrechnung");

  // Eine Seite lädt erst, wenn sie in Sichtweite kommt
  const letzte = seiten.getByTestId("pdf-seite").nth(5);
  await expect(letzte.getByRole("img")).toHaveCount(0);
  await letzte.scrollIntoViewIfNeeded();
  await geladen(letzte.getByRole("img", { name: "Seite 6 von 6" }));
  await expect(letzte.locator(".pdf-text-word", { hasText: "6" })).toBeAttached();

  // Der scrollende Bereich ist mit der Tastatur erreichbar
  await seiten.focus();
  await expect(seiten).toBeFocused();
  await axeHellUndDunkel(page);
});

test("die schnelle Vorschau aus den Kacheln zeigt die Seiten im Dialog", async ({ page }, info) => {
  const name = `dialog-${info.project.name}.pdf`;
  await hochladen(page, name, await pdf("Lieferschein", 2));
  const kacheln = page.getByRole("button", { name: "Kacheln" });
  if ((await kacheln.getAttribute("aria-pressed")) !== "true") await kacheln.click();
  try {
    const kachel = page.getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) });
    await kachel.getByRole("button", { name: "Vorschau" }).click();
    const dialog = page.getByRole("dialog", { name: `Vorschau: ${name}` });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("iframe, embed, object")).toHaveCount(0);
    await geladen(dialog.getByRole("img", { name: "Seite 1 von 2" }));
    await expect(dialog.locator(".pdf-text-word", { hasText: "Lieferschein" }).first()).toBeVisible();
    await axeHellUndDunkel(page);
    await dialog.getByRole("button", { name: "Schließen" }).click();
    await expect(dialog).toBeHidden();
  } finally {
    // Der Browser merkt sich die Kacheln; die anderen Tests erwarten die Liste
    await page.getByRole("button", { name: "Liste" }).click();
  }
});

test("ein PDF mit Passwort zeigt statt der Seiten eine Meldung mit dem Grund und dem Download", async ({
  page,
}, info) => {
  const name = `gesperrt-${info.project.name}.pdf`;
  const link = await hochladen(page, name, Buffer.from(await passwortPdf(`${info.project.name}-${randomUUID()}`)));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  await link.click();
  const meldung = page.getByRole("region", { name: "Vorschau" }).getByRole("alert");
  await expect(meldung).toContainText("Dieses PDF ist mit einem Passwort geschützt");
  await expect(meldung).toContainText("Das Original liegt unverändert im Archiv.");
  await expect(meldung.getByRole("link", { name: "Datei herunterladen" })).toHaveAttribute(
    "href",
    `/api/dokumente/${id}/datei`,
  );
  await expect(page.getByRole("img", { name: /^Seite \d+ von/ })).toHaveCount(0);
  await axeHellUndDunkel(page);
});

test("ein beschädigtes PDF zeigt eine Meldung, im Dialog wie auf der Seite des Dokuments", async ({ page }, info) => {
  const name = `kaputt-${info.project.name}.pdf`;
  const link = await hochladen(page, name, Buffer.from(`%PDF-1.7\nkein echtes PDF ${info.project.name}`));
  await link.click();
  const meldung = page.getByRole("region", { name: "Vorschau" }).getByRole("alert");
  await expect(meldung).toContainText("Dieses PDF lässt sich nicht lesen");
  await expect(meldung.getByRole("link", { name: "Datei herunterladen" })).toBeVisible();
  await axeHellUndDunkel(page);

  await page.goto("/archiv");
  const kacheln = page.getByRole("button", { name: "Kacheln" });
  if ((await kacheln.getAttribute("aria-pressed")) !== "true") await kacheln.click();
  try {
    const kachel = page.getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) });
    await kachel.getByRole("button", { name: "Vorschau" }).click();
    const dialog = page.getByRole("dialog", { name: `Vorschau: ${name}` });
    await expect(dialog.getByRole("alert")).toContainText("Dieses PDF lässt sich nicht lesen");
    await axeHellUndDunkel(page);
    await dialog.getByRole("button", { name: "Schließen" }).click();
  } finally {
    await page.getByRole("button", { name: "Liste" }).click();
  }
});

test("fehlt die Datei oder passt ihr Hash nicht mehr, behauptet die Meldung nicht, das Original sei unverändert", async ({
  page,
}, info) => {
  const name = `fehlt-${info.project.name}.pdf`;
  const link = await hochladen(page, name, await pdf("Fehlt", 1));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  // So antwortet der Server, wenn die Datei im Speicher fehlt oder ihr Hash nicht mehr stimmt (seitenbilder.ts)
  await page.route(new RegExp(`/api/dokumente/${id}/seiten(\\?.*)?$`), (r) =>
    r.fulfill({ status: 409, json: { fehler: "Die Datei fehlt oder wurde verändert" } }),
  );
  await link.click();
  const meldung = page.getByRole("region", { name: "Vorschau" }).getByRole("alert");
  await expect(meldung).toContainText("Die Datei dieses Dokuments fehlt oder wurde verändert");
  await expect(meldung).not.toContainText("unverändert");
  await axeHellUndDunkel(page);
});

test("nach „Weitere Seiten zeigen“ bleibt der Fokus im Bereich der Seiten, auch wenn der Knopf verschwindet", async ({
  page,
}, info) => {
  const name = `lang-${info.project.name}.pdf`;
  await (await hochladen(page, name, await pdf("Lang", 21))).click();
  const seiten = page.getByRole("region", { name: "Seiten des Dokuments" });
  const mehr = seiten.getByRole("button", { name: "Weitere Seiten zeigen (1 übrig)" });
  await mehr.focus();
  await page.keyboard.press("Enter");
  await expect(seiten.getByTestId("pdf-seite")).toHaveCount(21);
  await expect(mehr).toHaveCount(0);
  await expect(seiten).toBeFocused();
});

test("„Erneut versuchen“ auf einem Blatt ist auch im dunklen Theme dunkel auf dem weißen Blatt", async ({
  page,
}, info) => {
  const name = `blatt-${info.project.name}.pdf`;
  const link = await hochladen(page, name, await pdf("Blatt", 1));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  await page.route(new RegExp(`/api/dokumente/${id}/seiten/1\\?breite=`), (r) => r.fulfill({ status: 500, body: "" }));
  await page.emulateMedia({ colorScheme: "dark" });
  await link.click();
  const knopf = page.getByTestId("pdf-seite").getByRole("button", { name: "Erneut versuchen" });
  await expect(knopf).toBeVisible();
  // Das Blatt ist in beiden Themes weiß (DESIGN.md, Seitenansicht): der Knopf darauf hat die Farben des hellen Themes
  expect(await knopf.evaluate((k) => getComputedStyle(k).backgroundColor)).toBe("rgb(24, 24, 27)");
  // Mit der Tastatur, damit :focus-visible greift: vom Bereich der Seiten aus der nächste Tab-Halt
  await page.getByRole("region", { name: "Seiten des Dokuments" }).focus();
  await page.keyboard.press("Tab");
  await expect(knopf).toBeFocused();
  expect(await knopf.evaluate((k) => getComputedStyle(k).outlineColor)).toBe("rgb(9, 9, 11)");
});

test("„Erneut versuchen“ auf einem Blatt lässt sich anklicken, auch wenn der Text der Seite schon darüber liegt", async ({
  page,
}, info) => {
  const name = `klick-${info.project.name}.pdf`;
  const link = await hochladen(page, name, await pdf("Klick", 1));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  // Das Bild scheitert einmal (503, etwa nach einem Absturz des Arbeitsprozesses), der Text der Seite kommt
  const bild = new RegExp(`/api/dokumente/${id}/seiten/1\\?breite=`);
  await page.route(bild, (r) =>
    r.fulfill({ status: 503, headers: { "Retry-After": "5" }, json: { fehler: "Abgestürzt", code: "crashed" } }),
  );
  await link.click();
  const blatt = page.getByTestId("pdf-seite");
  await expect(blatt.locator(".pdf-text-word", { hasText: "Klick" })).toBeAttached();
  const knopf = blatt.getByRole("button", { name: "Erneut versuchen" });
  await expect(knopf).toBeVisible();
  await page.unroute(bild);
  // Mit Maus oder Finger, nicht über die Tastatur: Nichts darf über dem Knopf liegen
  await knopf.click({ timeout: 5000 });
  await geladen(blatt.getByRole("img", { name: "Seite 1 von 1" }));
});

test("nach „Erneut versuchen“ auf einem Blatt bleibt der Fokus im Bereich der Seiten", async ({ page }, info) => {
  const name = `fokus-${info.project.name}.pdf`;
  const link = await hochladen(page, name, await pdf("Fokus", 1));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  const bild = new RegExp(`/api/dokumente/${id}/seiten/1\\?breite=`);
  await page.route(bild, (r) => r.fulfill({ status: 500, body: "" }));
  await link.click();
  const seiten = page.getByRole("region", { name: "Seiten des Dokuments" });
  const knopf = seiten.getByRole("button", { name: "Erneut versuchen" });
  await expect(knopf).toBeVisible();
  await page.unroute(bild);
  await knopf.focus();
  // Der Knopf verschwindet mit dem neuen Versuch: Der Fokus darf nicht an den Anfang der Seite fallen (WCAG 2.4.3)
  await page.keyboard.press("Enter");
  await geladen(seiten.getByRole("img", { name: "Seite 1 von 1" }));
  await expect(seiten).toBeFocused();
});

test("die Leiste zeigt die aktuelle Seite, zoomt in Stufen und dreht die Ansicht", async ({ page }, info) => {
  const name = `leiste-${info.project.name}.pdf`;
  await (await hochladen(page, name, await pdf("Kontoauszug", 4))).click();
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const leiste = vorschau.getByRole("group", { name: "Ansicht" });
  const seiten = vorschau.getByRole("region", { name: "Seiten des Dokuments" });
  const erste = seiten.getByTestId("pdf-seite").first();
  await geladen(erste.getByRole("img", { name: "Seite 1 von 4" }));
  await expect(leiste).toContainText("Seite 1 von 4");

  // Die Zahl folgt dem Rollen: die Seite, deren Oberkante über der Mitte des Sichtbaren liegt
  await seiten
    .getByTestId("pdf-seite")
    .nth(2)
    .evaluate((el: HTMLElement) => {
      const bereich = el.closest("section")!;
      bereich.scrollTop = el.offsetTop - bereich.clientHeight / 2 + 10;
    });
  await expect(leiste).toContainText("Seite 3 von 4");

  // Heranzoomen macht die Blätter breiter als den Bereich; die Mitte des Sichtbaren bleibt auf Seite 3
  const breite = (await erste.boundingBox())!.width;
  await leiste.getByRole("button", { name: "Heranzoomen" }).click();
  await expect(leiste.getByRole("button", { name: "125 %, auf Breite einpassen" })).toBeVisible();
  await expect.poll(async () => (await erste.boundingBox())!.width).toBeCloseTo(breite * 1.25, 0);
  await expect(leiste).toContainText("Seite 3 von 4");
  // Ein Klick auf die Stufe passt wieder auf die Breite ein
  await leiste.getByRole("button", { name: "125 %, auf Breite einpassen" }).click();
  await expect.poll(async () => (await erste.boundingBox())!.width).toBeCloseTo(breite, 0);

  // Bis ans Ende der Stufen: Der Knopf bleibt fokussiert und tut nichts mehr
  const kleiner = leiste.getByRole("button", { name: "Herauszoomen" });
  await kleiner.click();
  await kleiner.click();
  await expect(kleiner).toHaveAttribute("aria-disabled", "true");
  await expect(kleiner).toBeFocused();
  await expect(leiste.getByRole("button", { name: "50 %, auf Breite einpassen" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(leiste.getByRole("button", { name: "50 %, auf Breite einpassen" })).toBeVisible();
  await leiste.getByRole("button", { name: "50 %, auf Breite einpassen" }).click();

  // Drehen legt die Seite quer: Die Fläche ist breiter als hoch, das Blatt darin um 90 Grad gedreht
  await leiste.getByRole("button", { name: "Drehen" }).click();
  await expect
    .poll(async () => {
      const kasten = (await erste.boundingBox())!;
      return kasten.width / kasten.height;
    })
    .toBeCloseTo(842 / 595, 1);
  const wort = erste.locator(".pdf-text-word", { hasText: "Kontoauszug" });
  await expect(wort).toBeVisible();
  // Gedreht steht das Wort senkrecht: sein Kasten ist höher als breit
  const kasten = (await wort.boundingBox())!;
  expect(kasten.height).toBeGreaterThan(kasten.width);
  await axeHellUndDunkel(page);
});

test("am Anfang und am Ende des Bereichs nennt die Leiste die erste und die letzte Seite, auch klein gezoomt", async ({
  page,
}, info) => {
  const name = `leiste-enden-${info.project.name}.pdf`;
  await (await hochladen(page, name, await pdf("Lieferschein", 4))).click();
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const leiste = vorschau.getByRole("group", { name: "Ansicht" });
  const seiten = vorschau.getByRole("region", { name: "Seiten des Dokuments" });
  await geladen(seiten.getByRole("img", { name: "Seite 1 von 4" }));
  // Klein gezoomt ist ein Blatt niedriger als die Hälfte des Sichtbaren
  await leiste.getByRole("button", { name: "Herauszoomen" }).click();
  await leiste.getByRole("button", { name: "Herauszoomen" }).click();
  await expect(leiste.getByRole("button", { name: "50 %, auf Breite einpassen" })).toBeVisible();

  // Ganz unten steht die letzte Seite vollständig im Bild
  await seiten.evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(leiste).toContainText("Seite 4 von 4");
  // Ganz oben die erste
  await seiten.evaluate((el: HTMLElement) => {
    el.scrollTop = 0;
  });
  await expect(leiste).toContainText("Seite 1 von 4");
});

test("beim Zoomen und Drehen bleibt die Mitte des Sichtbaren stehen, am Anfang der Anfang", async ({ page }, info) => {
  const name = `stelle-${info.project.name}.pdf`;
  await (await hochladen(page, name, await pdf("Mahnung", 6))).click();
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const leiste = vorschau.getByRole("group", { name: "Ansicht" });
  const seiten = vorschau.getByRole("region", { name: "Seiten des Dokuments" });
  const heran = leiste.getByRole("button", { name: "Heranzoomen" });
  await geladen(seiten.getByRole("img", { name: "Seite 1 von 6" }));
  /** Wo die Mitte des Sichtbaren im Inhalt liegt, als Anteil seiner Höhe */
  const mitte = () => seiten.evaluate((el: HTMLElement) => (el.scrollTop + el.clientHeight / 2) / el.scrollHeight);

  // Am Anfang bleibt der Anfang: Wer von oben heranzoomt, liest weiter den Kopf der ersten Seite
  await heran.click();
  await expect(leiste.getByRole("button", { name: "125 %, auf Breite einpassen" })).toBeVisible();
  expect(await seiten.evaluate((el: HTMLElement) => el.scrollTop)).toBe(0);
  await leiste.getByRole("button", { name: "125 %, auf Breite einpassen" }).click();
  await expect(leiste.getByRole("button", { name: "100 %, auf Breite einpassen" })).toBeVisible();

  // Mitten im Dokument: die Mitte von Seite 4 steht in der Mitte des Sichtbaren, bei 6 Seiten gut 58 % des Inhalts
  await seiten
    .getByTestId("pdf-seite")
    .nth(3)
    .evaluate((el: HTMLElement) => {
      const bereich = el.closest("section")!;
      bereich.scrollTop = el.offsetTop + el.offsetHeight / 2 - bereich.clientHeight / 2;
    });
  await expect(leiste).toContainText("Seite 4 von 6");
  expect(await mitte()).toBeCloseTo(3.5 / 6, 1);

  // Zwei Stufen heran: Der Inhalt ist anderthalbmal so hoch, in der Mitte steht dieselbe Stelle
  await heran.click();
  await heran.click();
  await expect(leiste.getByRole("button", { name: "150 %, auf Breite einpassen" })).toBeVisible();
  await expect.poll(mitte).toBeCloseTo(3.5 / 6, 2);
  await expect(leiste).toContainText("Seite 4 von 6");

  // Gedreht liegen die Seiten quer und sind niedriger; in der Mitte steht weiter die Mitte von Seite 4
  await leiste.getByRole("button", { name: "Drehen" }).click();
  const vierte = seiten.getByTestId("pdf-seite").nth(3);
  await expect
    .poll(async () => {
      const kasten = (await vierte.boundingBox())!;
      return kasten.width / kasten.height;
    })
    .toBeCloseTo(842 / 595, 1);
  await expect.poll(mitte).toBeCloseTo(3.5 / 6, 2);
  await expect(leiste).toContainText("Seite 4 von 6");
  // Das gedrehte Blatt füllt seine Fläche genau: so breit wie sie und so hoch wie sie
  const [flaeche, blatt] = [await vierte.boundingBox(), await vierte.locator("[data-blatt]").boundingBox()];
  expect(blatt!.width).toBeCloseTo(flaeche!.width, 0);
  expect(blatt!.height).toBeCloseTo(flaeche!.height, 0);
});

test("Heranzoomen holt das schärfere Bild nur für Blätter nahe am Sichtbaren, die anderen erst, wenn sie näher kommen", async ({
  page,
}, info) => {
  const name = `breiten-${info.project.name}.pdf`;
  const link = await hochladen(page, name, await pdf("Angebot", 8));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  await link.click();
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const leiste = vorschau.getByRole("group", { name: "Ansicht" });
  const seiten = vorschau.getByRole("region", { name: "Seiten des Dokuments" });
  const erste = seiten.getByRole("img", { name: "Seite 1 von 8" });
  const letzte = seiten.getByRole("img", { name: "Seite 8 von 8" });
  const adresse = (bild: Locator) => bild.evaluate((img: HTMLImageElement) => img.currentSrc);
  await geladen(erste);
  // Bis ans Ende, damit auch die letzte Seite ihr Bild hat, und zurück an den Anfang: Sie ist dann weit weg
  await seiten.getByTestId("pdf-seite").nth(7).scrollIntoViewIfNeeded();
  await geladen(letzte);
  await seiten.evaluate((el: HTMLElement) => {
    el.scrollTop = 0;
  });
  await expect(leiste).toContainText("Seite 1 von 8");
  // Der Browser meldet erst mit dem nächsten Bild, was noch nahe am Sichtbaren ist
  await page.evaluate(
    () => new Promise((fertig) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(fertig, 0)))),
  );
  expect(await adresse(erste)).not.toContain("breite=1800");

  const verlangt: string[] = [];
  const bild = new RegExp(`/api/dokumente/${id}/seiten/(\\d+)\\?breite=(\\d+)`);
  page.on("request", (anfrage) => {
    const treffer = bild.exec(anfrage.url());
    if (treffer) verlangt.push(`Seite ${treffer[1]} mit ${treffer[2]}`);
  });
  const heran = leiste.getByRole("button", { name: "Heranzoomen" });
  for (const _ of [125, 150, 200, 300]) await heran.click();
  await expect(leiste.getByRole("button", { name: "300 %, auf Breite einpassen" })).toBeVisible();

  // Dreimal so breit braucht die erste Seite die größte Breite, die der Server anbietet
  await expect.poll(() => adresse(erste)).toContain("breite=1800");
  // Die letzte Seite ist weit weg vom Sichtbaren: Der Zoom lädt ihr Bild nicht neu
  expect(verlangt.filter((v) => v.startsWith("Seite 8 "))).toEqual([]);
  // Kommt sie näher, folgt auch sie dem Zoom
  await seiten.getByTestId("pdf-seite").nth(7).scrollIntoViewIfNeeded();
  await expect.poll(() => adresse(letzte)).toContain("breite=1800");
});

test("der Hinweis auf einem Blatt, das sich nicht laden lässt, steht auch in der gedrehten Ansicht aufrecht", async ({
  page,
}, info) => {
  const name = `aufrecht-${info.project.name}.pdf`;
  const link = await hochladen(page, name, await pdf("Aufrecht", 1));
  const id = (await link.getAttribute("href"))!.split("/").pop()!;
  await page.route(new RegExp(`/api/dokumente/${id}/seiten/1\\?breite=`), (r) => r.fulfill({ status: 500, body: "" }));
  await link.click();
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const blatt = vorschau.getByTestId("pdf-seite");
  const knopf = blatt.getByRole("button", { name: "Erneut versuchen" });
  await expect(knopf).toBeVisible();
  await vorschau.getByRole("group", { name: "Ansicht" }).getByRole("button", { name: "Drehen" }).click();
  // Das Blatt bleibt hochkant stehen, der Knopf ist breiter als hoch: Niemand liest den Hinweis mit schiefem Kopf
  const [flaeche, kasten] = [await blatt.boundingBox(), await knopf.boundingBox()];
  expect(flaeche!.width / flaeche!.height).toBeCloseTo(595 / 842, 1);
  expect(kasten!.width).toBeGreaterThan(kasten!.height);
});

test("Angriff: Nach dem Abmelden zeigt derselbe Browser Bild und Text einer Seite nicht mehr aus seinem Cache", async ({
  page,
  context,
}, info) => {
  const name = `cache-${info.project.name}.pdf`;
  await (await hochladen(page, name, await pdf("Vertraulich", 1))).click();
  const seiten = page.getByRole("region", { name: "Seiten des Dokuments" });
  const bild = seiten.getByRole("img", { name: "Seite 1 von 1" });
  await geladen(bild);
  await expect(seiten.locator(".pdf-text-word", { hasText: "Vertraulich" })).toBeAttached();
  const bildAdresse = await bild.evaluate((img: HTMLImageElement) => img.currentSrc);
  const textAdresse = bildAdresse.replace(/\?.*$/, "/text");

  // Abgemeldet: Die Sitzung ist weg. Nur das Cookie, nicht die Abmeldung am Server, sie gälte für alle Tests danach
  const sitzung = await context.cookies();
  await context.clearCookies();
  try {
    // Wer danach am selben Browser sitzt, öffnet die Adressen aus dem Verlauf: Der Server muss gefragt werden und lehnt ab
    expect((await page.goto(bildAdresse))?.status(), "Seitenbild").toBe(401);
    const text = await page.goto(textAdresse);
    expect(text?.status(), "Text der Seite").toBe(401);
    expect(await text?.text()).not.toContain("Vertraulich");
  } finally {
    await context.addCookies(sitzung);
  }
});
