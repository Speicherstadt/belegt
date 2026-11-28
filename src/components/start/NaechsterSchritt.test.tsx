import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Ich, Start } from "../../lib/api.ts";
import { APP_DOKU, NaechsterSchritt, naechsterSchritt } from "./NaechsterSchritt.tsx";

const ich = (role: Ich["role"], recht?: Ich["recht"]) => ({ role, recht }) as Ich;
const start = (gesamt: number, eingang: number) => ({ gesamt, eingang }) as Start;

describe("naechsterSchritt", () => {
  it("zeigt Inhaber und Mitarbeiter mit Recht bearbeiten die Aufgabe", () => {
    for (const wer of [ich("inhaber"), ich("mitarbeiter", "bearbeiten")]) {
      expect(naechsterSchritt(start(0, 0), wer)).toBe("hochladen");
      expect(naechsterSchritt(start(5, 1), wer)).toBe("einordnen");
      expect(naechsterSchritt(start(5, 0), wer)).toBe("erledigt");
    }
  });

  it("zeigt Steuerberatung, Prüfer und Mitarbeiter mit Recht lesen keine Karte", () => {
    for (const wer of [ich("steuerberatung"), ich("pruefer"), ich("mitarbeiter", "lesen"), ich("mitarbeiter")])
      expect(naechsterSchritt(start(0, 0), wer)).toBeNull();
  });

  it("nimmt das leere Archiv vor dem Eingang", () => {
    expect(naechsterSchritt(start(0, 3), ich("inhaber"))).toBe("hochladen");
  });
});

async function karte(s: Start, wer: Ich) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <NaechsterSchritt start={s} ich={wer} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

describe("NaechsterSchritt", () => {
  it("nennt Einzahl und Mehrzahl und hat genau einen Knopf", async () => {
    const eins = await karte(start(4, 1), ich("inhaber"));
    expect(eins).toContain("1 Dokument einordnen");
    const viele = await karte(start(40, 16), ich("inhaber"));
    expect(viele).toContain("16 Dokumente einordnen");
    expect(viele.match(/<a /g)).toHaveLength(1);
    expect(viele).toContain('href="/eingang"');
    expect(viele).not.toContain("<details");
  });

  it("ist bei „Alles erledigt“ ohne Knopf", async () => {
    const html = await karte(start(4, 0), ich("inhaber"));
    expect(html).toContain("Alles erledigt");
    expect(html).not.toContain("<a ");
  });

  it("klappt „Andere Wege“ im leeren Archiv zu und nur für den Inhaber", async () => {
    const html = await karte(start(0, 0), ich("inhaber"));
    expect(html).toMatch(/<details(?![^>]*open)/);
    expect([...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((a) => a[1]).slice(1)).toEqual([
      "/quellen",
      "/quellen?bereich=umzug",
      APP_DOKU,
    ]);
    const mitarbeiter = await karte(start(0, 0), ich("mitarbeiter", "bearbeiten"));
    expect(mitarbeiter).toContain("Erstes Dokument hochladen");
    expect(mitarbeiter).not.toContain("Andere Wege");
  });

  it("zeigt Steuerberatung nichts", async () => {
    expect(await karte(start(0, 0), ich("steuerberatung"))).toBe("");
  });
});
