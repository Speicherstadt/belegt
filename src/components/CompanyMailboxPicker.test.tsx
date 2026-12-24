import { describe, expect, it } from "vitest";
import { ApiFehler, type CompanyMailboxList } from "../lib/api.ts";
import { connectAll, isFree, isSelectable } from "./CompanyMailboxPicker.tsx";

const postfach = (mehr: Partial<CompanyMailboxList["postfaecher"][number]> = {}) => ({
  id: "a",
  adresse: "a@firma.example",
  name: "A",
  gefundenAm: "2026-01-01T00:00:00Z",
  verschwundenAm: null,
  gesehen: true,
  ordner: [],
  deaktiviert: [],
  ...mehr,
});

describe("Firmenpostfächer anbinden", () => {
  it("macht nach einem Fehler mit den übrigen weiter und nennt den Grund je Postfach", async () => {
    const stand: number[] = [];
    const wahl = ["a", "b", "c"].map((id) => ({ id, adresse: `${id}@firma.example` }));
    const r = await connectAll(
      wahl,
      ["posteingang"],
      async (id) => {
        if (id === "b") throw new ApiFehler(422, "roh", undefined, undefined, false, "anmeldung");
        return { ordner: ["INBOX"] };
      },
      (n) => stand.push(n),
    );
    expect(r.angebunden).toBe(2);
    expect(r.fehler).toEqual([
      { id: "b", adresse: "b@firma.example", grund: expect.stringContaining("Exchange lässt die App nicht hinein") },
    ]);
    expect(stand).toEqual([1, 2, 3]);
  });

  it("nimmt mit „alle freien“ nur, was es noch gibt und was nicht schon ganz angebunden ist", () => {
    expect(isFree(postfach())).toBe(true);
    expect(isFree(postfach({ ordner: ["INBOX"] }))).toBe(true);
    expect(isFree(postfach({ ordner: ["INBOX", "Sent"] }))).toBe(false);
    // Mehrere Ordner für Gesendetes: Der Posteingang fehlt noch
    expect(isFree(postfach({ ordner: ["Gesendete Elemente", "Sent"] }))).toBe(true);
    expect(isFree(postfach({ verschwundenAm: "2026-01-02T00:00:00Z" }))).toBe(false);
    // Einzeln wählbar bleibt es: Ein zweiter Ordner für Gesendetes kann später dazukommen
    expect(isSelectable(postfach({ ordner: ["INBOX", "Sent"] }))).toBe(true);
    expect(isSelectable(postfach({ verschwundenAm: "2026-01-02T00:00:00Z" }))).toBe(false);
  });
});
