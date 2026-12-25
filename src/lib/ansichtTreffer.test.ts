import { expect, it } from "vitest";
import { viewFromParams } from "../../shared/archive-view.ts";
import { tileSort } from "./ansichtTreffer.ts";

it.each([
  ["Suchtext ohne eigene Wahl", { suche: "Miete" }, "neu"],
  ["Suchtext mit „Beste Treffer“", { suche: "Miete", sortierung: "treffer" }, "neu"],
  ["Suchtext mit eigener Wahl", { suche: "Miete", sortierung: "frist" }, "frist"],
  ["ohne Suchtext", { sortierung: "titel" }, "titel"],
  ["ohne alles", {}, "neu"],
])("Kachel einer gespeicherten Ansicht: %s", (_name, parameters, expected) => {
  expect(tileSort(viewFromParams(parameters))).toBe(expected);
});
