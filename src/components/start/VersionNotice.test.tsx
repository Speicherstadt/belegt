import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { VersionCheck } from "../../../shared/api/health.ts";
import { operationKeys } from "../../lib/keys.ts";
import { VersionNotice } from "./VersionNotice.tsx";

function render(check?: Partial<VersionCheck>) {
  const client = new QueryClient();
  const base: VersionCheck = { an: true, installiert: "0.1.4", geprueftAm: null, neu: null };
  if (check) client.setQueryData(operationKeys.versionCheck, { ...base, ...check });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <VersionNotice />
    </QueryClientProvider>,
  );
}

describe("Hinweis auf neue Versionen", () => {
  it("sagt ausgeschaltet vor dem Knopf, was das Einschalten bedeutet", () => {
    const html = render({ an: false });
    expect(html).toContain("Hinweis auf neue Versionen: aus");
    for (const text of ["einmal am Tag", "GitHub", "IP-Adresse", "nichts über deine Installation"])
      expect(html.indexOf(text)).toBeGreaterThan(-1);
    expect(html.indexOf("IP-Adresse")).toBeLessThan(html.indexOf(">Einschalten<"));
    expect(html).not.toContain("Installiert ist");
  });

  it("nennt die neue Version mit Link und rät zur Sicherung, ohne aufgeklappt zu werden", () => {
    const hinweise = "https://github.com/Speicherstadt/belegt/releases/tag/v0.2.0";
    const html = render({ geprueftAm: "2026-12-25T10:00:00.000Z", neu: { version: "0.2.0", hinweise } });
    const vorne = html.slice(0, html.indexOf("<details"));
    expect(vorne).toContain("Belegt 0.2.0 ist da, installiert ist 0.1.4. Sichere vor dem Update.");
    expect(vorne).toContain(`href="${hinweise}"`);
    expect(html).toContain(">Ausschalten<");
  });

  it("bleibt ohne Antwort ruhig und zeigt ohne Daten nichts", () => {
    expect(render({})).toContain("Von GitHub gibt es noch keine Antwort.");
    expect(render({})).not.toContain('role="alert"');
    expect(render({ geprueftAm: "2026-12-25T10:00:00.000Z" })).toContain("gab es keine neuere Version");
    expect(render()).toBe("");
  });
});
