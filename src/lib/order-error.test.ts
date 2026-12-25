import { afterEach, expect, it, vi } from "vitest";
import { overwriteGetLocale } from "../paraglide/runtime.js";
import { api } from "./api.ts";
import { orderErrorText } from "./order-error.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  overwriteGetLocale(() => "de");
});

const failure = async (status: number, body: object) => {
  vi.stubGlobal("fetch", async () => Response.json(body, { status }));
  return orderErrorText(
    await api.ordnen("x", {}).then(
      () => expect.unreachable(),
      (e: Error) => e,
    ),
  );
};

it.each([
  ["de", /^Die Änderung ist gespeichert\./],
  ["en", /^Your change is saved\./],
] as const)(
  "sagt auf %s nicht „nicht gespeichert“, wenn nur der Zugriff nicht im Protokoll steht",
  async (language, text) => {
    overwriteGetLocale(() => language);
    expect(await failure(503, { fehler: "vom Server", code: "saved_not_logged" })).toMatch(text);
  },
);

it("nennt andere Fehler als nicht gespeichert, mit dem Grund des Servers", async () => {
  expect(await failure(409, { fehler: "Dieser Tag fehlt" })).toBe("Nicht gespeichert: Dieser Tag fehlt");
});
