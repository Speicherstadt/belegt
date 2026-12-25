import { describe, expect, it } from "vitest";
import type { Scope } from "../../shared/roles.ts";
import { invalidAddresses, isScopeComplete, scopeToSave } from "./scope.ts";

const scope = (part: Partial<Scope>): Scope => ({
  tags: ["t"],
  dokumenttypen: [],
  korrespondenten: ["k"],
  ohneTags: ["x"],
  ohneOrdnung: true,
  ...part,
});

describe("Sichtbereich speichern", () => {
  it("schreibt Adressen klein, einmal und ohne leere Zeilen", () => {
    const s = scope({ mailadressen: [" Mia@Example.org", "", "mia@example.org", "info@example.org"] });
    expect(scopeToSave(s)).toEqual({
      ...scope({}),
      mailadressen: ["mia@example.org", "info@example.org"],
      nurEigeneMails: false,
    });
    expect(isScopeComplete(s)).toBe(true);
  });

  it("lässt mit „nur eigene Mails“ die übrige Auswahl weg, aber nie die ausgeschlossenen Tags", () => {
    expect(scopeToSave(scope({ mailadressen: ["mia@example.org"], nurEigeneMails: true }))).toEqual({
      tags: [],
      dokumenttypen: [],
      korrespondenten: [],
      ohneTags: ["x"],
      ohneOrdnung: false,
      mailadressen: ["mia@example.org"],
      nurEigeneMails: true,
    });
  });

  it("speichert nicht mit ungültigen Adressen, zu vielen oder „nur eigene Mails“ ohne Adresse", () => {
    const typo = scope({ mailadressen: ["mia@example.org", "mia"] });
    expect(invalidAddresses(typo)).toEqual(["mia"]);
    expect(isScopeComplete(typo)).toBe(false);
    expect(isScopeComplete(scope({ nurEigeneMails: true, mailadressen: [""] }))).toBe(false);
    expect(isScopeComplete(scope({ mailadressen: Array.from({ length: 51 }, (_, i) => `a${i}@example.org`) }))).toBe(
      false,
    );
    expect(isScopeComplete(scope({}))).toBe(true);
  });
});
