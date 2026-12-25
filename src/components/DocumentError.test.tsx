import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import { overwriteGetLocale } from "../paraglide/runtime.js";
import { DocumentError } from "./DocumentError.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  overwriteGetLocale(() => "de");
});

/** Was die Seite eines Dokuments zeigt, wenn der Server so antwortet */
const shown = async (answer: () => Promise<Response>) => {
  vi.stubGlobal("fetch", answer);
  const error = await api.dokument("x").then(
    () => expect.unreachable(),
    (e: Error) => e,
  );
  return renderToStaticMarkup(<DocumentError error={error} retry={() => {}} />);
};
const json = (status: number, body: object) => async () => Response.json(body, { status });

describe("Ein Dokument lässt sich nicht öffnen", () => {
  it("sagt nur bei 404, dass es das Dokument nicht gibt", async () => {
    const html = await shown(json(404, { fehler: "Nicht gefunden" }));
    expect(html).toContain("Dieses Dokument gibt es nicht.");
    expect(html).not.toContain("<button");
  });

  it.each([
    ["de", "nicht protokollieren", "Erneut versuchen"],
    ["en", "could not log the access", "Try again"],
  ] as const)("nennt auf %s das gestörte Zugriffsprotokoll als Grund", async (language, reason, button) => {
    overwriteGetLocale(() => language);
    const html = await shown(json(503, { fehler: "vom Server", code: "not_logged" }));
    expect(html).toContain(reason);
    expect(html).toContain(button);
    expect(html).not.toMatch(/gibt es nicht|does not exist|vom Server/);
  });

  it("zeigt sonst die Meldung des Servers", async () => {
    const html = await shown(json(403, { fehler: "Sichtbereich ungültig" }));
    expect(html).toContain("Sichtbereich ungültig");
    expect(html).not.toContain("gibt es nicht");
  });

  it.each([
    ["einer Seite des Proxys", async () => new Response("<h1>502 Bad Gateway</h1>", { status: 502 })],
    ["keiner Verbindung", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("zeigt bei %s den Rohtext nur unter Details", async (_, answer) => {
    const html = await shown(answer);
    expect(html).toContain("Deine Dokumente sind nicht verloren.");
    expect(html).toContain("<details");
    expect(html).not.toContain("gibt es nicht");
  });
});
