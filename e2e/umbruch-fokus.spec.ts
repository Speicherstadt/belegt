import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { filterOeffnen } from "./liste.ts";

const axe = (page: Page) => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();

async function pdf(text: string) {
  const doc = await PDFDocument.create();
  doc.setSubject(`umbruch-${text}-${Date.now()}`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage().drawText(text, { x: 50, y: 700, size: 18, font });
  return Buffer.from(await doc.save());
}

/** Seitliches Scrollen: Die Seite ist breiter als das Fenster (Messung aus Issue #3) */
async function breiteUeberschuss(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.describe("bei 390 px Breite", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Verfahrensdokumentation scrollt nicht seitwärts", async ({ page }) => {
    await page.goto("/verfahrensdoku?bereich=dokument");
    await expect(page.getByRole("heading", { level: 1, name: "Verfahrensdokumentation" })).toBeVisible();
    await expect(page.getByText(/^Stand .* · Belegt /)).toBeVisible();
    expect(await breiteUeberschuss(page)).toBeLessThanOrEqual(0);
    expect((await axe(page)).violations).toEqual([]);
  });

  test("Dokumentseite mit Prüfwert scrollt nicht seitwärts", async ({ page }, info) => {
    // Lange Dateinamen ohne Leerzeichen sind bei Scans üblich
    const name = `umbruch-${info.project.name}-${Date.now()}-${"x".repeat(70)}.pdf`;
    await page.goto("/archiv");
    await page.getByTestId("upload").setInputFiles({ name, mimeType: "application/pdf", buffer: await pdf("Umbruch") });
    await page.getByRole("link", { name, exact: true }).click();
    await page.getByRole("tab", { name: "Verlauf" }).click();
    await expect(page.locator("dd.font-mono").first()).toBeVisible();
    expect(await breiteUeberschuss(page)).toBeLessThanOrEqual(0);
    expect((await axe(page)).violations).toEqual([]);
  });
});

// Issue #57: Die Karte „Unveränderbarkeit“ ließ bei 1024 bis etwa 1260 px die Seite seitwärts wachsen
for (const breite of [375, 390, 1024, 1100, 1180, 1260]) {
  test(`Startseite scrollt bei ${breite} px nicht seitwärts`, async ({ page }) => {
    await page.setViewportSize({ width: breite, height: 800 });
    await page.goto("/");
    const kette = page.getByRole("region", { name: "Unveränderbarkeit" });
    await expect(kette.getByRole("definition").first()).toBeVisible();
    expect(await breiteUeberschuss(page)).toBeLessThanOrEqual(0);
    // Auch die Liste selbst läuft nicht über ihre Karte
    const dl = kette.locator("dl");
    expect(await dl.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });
}

/** Wird die Mitte des Elements von einem anderen Element getroffen? Nur, wenn sie im Fenster liegt */
const verdeckt = (page: Page, sel: string | null) =>
  page.evaluate((s) => {
    const el = s ? document.querySelector(s) : document.activeElement;
    // Der Sprunglink liegt unter der Seitenleiste (Sidebar.tsx), nicht unter der Kopfleiste
    if (!el || el.getAttribute("href") === "#inhalt") return false;
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) return false;
    const oben = document.elementFromPoint(x, y);
    return !!oben && !el.contains(oben) && !oben.contains(el);
  }, sel);

/** Von unten rückwärts durch die Startseite: Welche fokussierten Elemente liegen unter einem anderen? */
async function rueckwaertsTabben(page: Page) {
  await page.goto("/");
  await expect(page.locator("#start-zahlen")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const verdeckte: string[] = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Shift+Tab");
    if (await verdeckt(page, null))
      verdeckte.push(await page.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 30) ?? ""));
  }
  return verdeckte;
}

// Zweispaltig steht der Name neben dem Wert: Der Abstand für die einspaltige Ansicht muss dann weg
test("Karte „Unveränderbarkeit“ hat bei 768 px zweispaltig keinen Abstand über den Namen", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 800 });
  await page.goto("/");
  const dt = page.getByRole("region", { name: "Unveränderbarkeit" }).locator("dt");
  await expect(dt.first()).toBeVisible();
  const oben = await dt.evaluateAll((l) => l.map((e) => getComputedStyle(e).marginTop));
  expect(oben.length).toBeGreaterThan(1);
  expect(oben.filter((o) => o !== "0px")).toEqual([]);
});

// Issue #57: Die Kopfleiste darf weder „Überblick“ noch ein fokussiertes Element verdecken (WCAG 2.4.11)
test.describe("Kopfleiste bei 375 px", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("verdeckt „Überblick“ beim Scrollen nicht", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#start-zahlen")).toBeVisible();
    // Die Überschrift kommt nach oben und bleibt dabei lesbar, bis sie den Rand des Fensters erreicht
    const bis = await page.evaluate(
      () => (document.querySelector("#start-zahlen")?.getBoundingClientRect().top ?? 0) - 120,
    );
    for (const y of [0, bis / 2, Math.max(bis, 0)]) {
      await page.evaluate((v) => window.scrollTo(0, v), y);
      expect(await verdeckt(page, "#start-zahlen"), `Scroll ${y}`).toBe(false);
    }
  });

  test("lässt beim Rückwärts-Tabben kein fokussiertes Element unter sich", async ({ page }) => {
    expect(await rueckwaertsTabben(page)).toEqual([]);
  });
});

// Ab lg klebt die Kopfleiste; `lg:scroll-pt-14` auf html hält fokussierte Elemente darunter frei
test.describe("Kopfleiste bei 1280 x 500 px", () => {
  test.use({ viewport: { width: 1280, height: 500 } });

  test("lässt beim Rückwärts-Tabben kein fokussiertes Element unter sich", async ({ page }) => {
    expect(await rueckwaertsTabben(page)).toEqual([]);
  });
});

// Unter 1024 px klebt die Kopfleiste nicht, muss aber über der Seite liegen: sonst malen positionierte Elemente der
// Seite (Filterknöpfe, „←“) über die aufgeklappte Suche und das Glocken-Panel
// Bei 1000 px reicht die Liste (rechts) nicht bis zu den Knöpfen (links)
for (const breite of [390, 768]) {
  test.describe(`Kopfleiste bei ${breite} px`, () => {
    test.use({ viewport: { width: breite, height: 844 } });

    /** Tastet das Raster der Fläche ab: Welche Punkte liegen nicht in der Fläche oder einem ihrer Kinder? */
    const verdeckteStellen = (page: Page, sel: string) =>
      page.evaluate((s) => {
        const fl = document.querySelector(s);
        if (!fl) return ["fehlt"];
        const r = fl.getBoundingClientRect();
        const stellen: string[] = [];
        for (let x = r.x + 4; x < r.right - 2; x += 12)
          for (let y = r.y + 4; y < r.bottom - 2; y += 12) {
            const oben = document.elementFromPoint(x, y);
            if (!oben || !fl.contains(oben)) stellen.push(`${Math.round(x)}/${Math.round(y)} ${oben?.tagName}`);
          }
        return stellen;
      }, sel);

    test("die Trefferliste der Suche liegt über den Filterknöpfen im Archiv", async ({ page }, info) => {
      // Die Filterknöpfe gibt es erst, wenn es Tags, Korrespondenten und Dokumenttypen gibt; alle heißen so, dass die Suche sie findet
      const wort = `kopf${info.project.name}${Date.now()}`;
      // Viele Treffer, damit die Liste bis über die Filterknöpfe reicht
      for (let i = 0; i < 10; i++)
        await page.request.post("/api/tags", { data: { name: `${wort} a${i}`, farbe: "blau" } });
      await page.request.post("/api/korrespondenten", { data: { name: `${wort} k` } });
      await page.request.post("/api/dokumenttypen", { data: { name: `${wort} b`, vorgabeArt: null } });
      await page.goto("/archiv");
      await filterOeffnen(page);
      await expect(page.getByRole("button", { name: /^Tags/ })).toBeVisible();
      await page.getByRole("searchbox", { name: "Suche in allen Dokumenten" }).fill(wort);
      await expect(page.getByRole("list", { name: "Treffer" })).toContainText(`${wort} b`);
      expect(await verdeckteStellen(page, 'ul[aria-label="Treffer"]')).toEqual([]);
    });

    test("das Panel der Glocke liegt über dem Knopf „←“ auf der Dokumentseite", async ({ page }, info) => {
      // Die Blätter-Knöpfe „←“ und „→“ gibt es nur, wenn man aus einer Liste mit mehreren Dokumenten kommt
      const stamm = `glocke-${info.project.name}-${Date.now()}`;
      await page.goto("/archiv");
      for (const n of ["a", "b"])
        await page.getByTestId("upload").setInputFiles({
          name: `${stamm}-${n}.pdf`,
          mimeType: "application/pdf",
          buffer: await pdf(`${stamm}-${n}`),
        });
      await page.getByRole("searchbox", { name: "Volltext in Dokumenten, Mails und Anhängen oder ASN" }).fill(stamm);
      await page.getByRole("link", { name: `${stamm}-a.pdf`, exact: true }).click();
      await expect(page.getByRole("button", { name: "←" })).toBeVisible();
      await page.getByRole("button", { name: /^Verarbeitung:/ }).click();
      await expect(page.getByRole("status").filter({ hasText: "gelesen" })).toBeVisible();
      expect(await verdeckteStellen(page, '[role="status"]')).toEqual([]);
    });
  });
}

test("Suchfeld im Archiv zeigt den Fokus am Rand", async ({ page }) => {
  await page.goto("/archiv");
  const such = page.getByRole("searchbox", { name: "Volltext in Dokumenten, Mails und Anhängen oder ASN" });
  const label = page.locator("label").filter({ has: such });
  const rand = () => label.evaluate((el) => getComputedStyle(el).borderTopColor);
  const vorher = await rand();
  await such.focus();
  await expect.poll(rand).not.toBe(vorher);
  // Kein Doppelrahmen: Das Feld selbst zeichnet keinen eigenen Ring
  expect(await such.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`globale Fokusregel (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/archiv");
    // Eigene Bausteine auf der Seite, damit nichts von der Datenlage abhängt
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div id="fokus"><button>k</button><a href="#fokus">l</a><input type="checkbox" aria-label="c"><input type="text" aria-label="t" class="h-9 rounded-md border border-border bg-bg px-3"></div>',
      );
    });
    const fg = await page.evaluate(() => {
      const e = document.createElement("i");
      e.style.color = "var(--fg)";
      document.body.append(e);
      const c = getComputedStyle(e).color;
      e.remove();
      return c;
    });
    const stil = (sel: string) =>
      page.locator(sel).evaluate((el) => {
        const s = getComputedStyle(el);
        return { w: s.outlineWidth, o: s.outlineOffset, f: s.outlineColor, r: s.borderTopColor };
      });
    for (const sel of ["#fokus button", "#fokus a", "#fokus input[type=checkbox]"]) {
      await page.keyboard.press("Tab"); // zuletzt Tastatur benutzt, dann greift :focus-visible auch bei focus()
      await page.locator(sel).focus();
      expect(await stil(sel), sel).toMatchObject({ w: "2px", o: "2px", f: fg });
    }
    await page.keyboard.press("Tab");
    await page.locator("#fokus input[type=text]").focus();
    expect(await stil("#fokus input[type=text]")).toMatchObject({ w: "2px", o: "0px", f: fg, r: fg });
  });
}

// Windows-Kontrastmodus: Farben werden ersetzt, ein Rand, der nur die Farbe wechselt, zeigt dann keinen Fokus
test("Suchfeld zeigt den Fokus auch bei erzwungenen Farben", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/archiv");
  const such = page.getByRole("searchbox", { name: "Volltext in Dokumenten, Mails und Anhängen oder ASN" });
  const label = page.locator("label").filter({ has: such });
  const zustand = async () => ({
    rand: await label.evaluate((el) => getComputedStyle(el).borderTopColor),
    ring: await such.evaluate((el) => {
      const s = getComputedStyle(el);
      return s.outlineStyle === "none" ? "kein" : `${s.outlineWidth} ${s.outlineStyle} ${s.outlineColor}`;
    }),
  });
  const vorher = await zustand();
  await page.keyboard.press("Tab");
  await such.focus();
  await expect(such).toBeFocused();
  expect(await zustand()).not.toEqual(vorher);
});

// WCAG 2.4.11: Ab 1024 px steht die Seitenleiste dauerhaft; der fokussierte Sprunglink muss über ihr liegen
test.describe("bei 1280 px Breite", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Sprunglink liegt fokussiert über der Seitenleiste", async ({ page }) => {
    await page.goto("/archiv");
    const sprung = page.getByRole("link", { name: "Zum Inhalt springen" });
    await expect(page.getByRole("searchbox").first()).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(sprung).toBeFocused();
    const getroffen = await sprung.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
    });
    expect(getroffen).toBe(true);
  });
});
