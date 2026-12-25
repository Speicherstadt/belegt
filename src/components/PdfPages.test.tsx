import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import { overwriteGetLocale } from "../paraglide/runtime.js";
import { pdfErrorText } from "./PdfPages.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  overwriteGetLocale(() => "de");
});

/** Was die Fehlerkarte der Vorschau zeigt, wenn der Server so antwortet */
const card = async (status: number, body: object) => {
  vi.stubGlobal("fetch", async () => Response.json(body, { status }));
  return pdfErrorText(
    await api.seiten("x", "original").then(
      () => expect.unreachable(),
      (e: Error) => e,
    ),
  );
};

it.each([
  ["de", "Belegt konnte den Zugriff nicht protokollieren"],
  ["en", "Belegt could not log the access"],
] as const)(
  "nennt auf %s das gestörte Zugriffsprotokoll, nicht Auslastung, und bietet keinen Download an",
  async (language, reason) => {
    overwriteGetLocale(() => language);
    // Der Download scheiterte am selben Grund
    expect(await card(503, { fehler: "vom Server", code: "not_logged" })).toEqual({
      message: expect.stringContaining(reason),
      retry: true,
      download: false,
    });
  },
);

it("nennt die Vorschau ausgelastet, wenn zu viele Seiten warten", async () => {
  const { message, retry } = await card(503, { fehler: "vom Server", code: "busy" });
  expect(message).toMatch(/^Die Vorschau ist gerade ausgelastet\./);
  expect(retry).toBe(true);
});
