import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ACCESS_KINDS } from "../../shared/access-log.ts";
import type { AccessEntry, AccessPage, AccessLogSettings as Settings } from "../../shared/api/access-log.ts";
import { accessKeys } from "../lib/keys.ts";
import { AccessEntries } from "./AccessEntries.tsx";
import { AccessLogNotice, AccessLogSettings, DocumentAccesses } from "./AccessLog.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const entry = (id: number, change: Partial<AccessEntry> = {}): AccessEntry => ({
  id,
  zeit: "2026-12-25T10:00:00.000Z",
  art: "geoeffnet",
  wer: { art: "person", id: "u1", name: "mia@example.org", entzogen: false },
  ohneAntwort: false,
  dokument: { id: "d1", asn: 7, name: "Vertrag", geloescht: false },
  ...change,
});

function render(node: ReactNode, settings: Settings, entries: AccessEntry[] = [], gesamt = entries.length) {
  const client = new QueryClient();
  client.setQueryData(accessKeys.accessLog, settings);
  const page: AccessPage = { eintraege: entries, gesamt, proSeite: 50, wer: [] };
  client.setQueryData(accessKeys.accessList({ dokument: "d1" }), page);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("Einstellung", () => {
  it("nennt ausgeschaltet, was vorher zu klären ist, und schlägt 30 Tage vor", () => {
    const html = render(<AccessLogSettings />, { an: false, tage: 30 });
    expect(html).toContain("Ausgeschaltet. Belegt hält keine Zugriffe fest.");
    for (const text of ["Rechtsgrundlage", "Betriebsrat", "Fachperson", 'value="30"', ">Einschalten<"])
      expect(html).toContain(text);
    expect(html).not.toContain(">Ausschalten<");
  });

  it("bietet eingeschaltet Frist und Ausschalten an", () => {
    const html = render(<AccessLogSettings />, { an: true, tage: 1 });
    expect(html).toContain("Belegt löscht jeden Eintrag nach 1 Tag.");
    expect(html).toContain("andere Kopien der Datenbank können sie länger enthalten");
    expect(html).toContain(">Frist speichern<");
    expect(html).toContain(">Ausschalten<");
    expect(html).not.toContain("Betriebsrat");
  });
});

describe("am Dokument", () => {
  const at = <DocumentAccesses dokumentId="d1" />;

  it("fehlt, solange nichts protokolliert ist, und bleibt nach dem Ausschalten, bis die Einträge weg sind", () => {
    expect(render(at, { an: false, tage: 30 })).toBe("");
    expect(render(at, { an: true, tage: 30 })).toContain("Keine Zugriffe");
    expect(render(at, { an: false, tage: 30 }, [entry(1)])).toContain("mia@example.org");
  });

  it("zeigt zehn und führt bei mehr zur ganzen Liste", () => {
    const entries = Array.from({ length: 11 }, (_, i) => entry(i));
    const html = render(at, { an: true, tage: 30 }, entries, 60);
    expect(html.match(/<li/g)).toHaveLength(10);
    expect(html).toContain("Alle 60 Zugriffe ansehen");
  });
});

describe("Einträge", () => {
  it("nennt eine Weitergabe ohne Antwort einen Versuch, nicht gesendet", () => {
    const html = renderToStaticMarkup(<AccessEntries entries={[entry(1, { art: "workflow", ohneAntwort: true })]} />);
    expect(html).toContain("Senden versucht, noch ohne Antwort des Empfängers");
    expect(html).not.toContain("Original gesendet");
  });

  it("benennt jede Art, Programme, Entzogenes und Gelöschtes", () => {
    const labels = ACCESS_KINDS.map((art, i) => renderToStaticMarkup(<AccessEntries entries={[entry(i, { art })]} />));
    expect(new Set(labels).size).toBe(ACCESS_KINDS.length);
    const html = renderToStaticMarkup(
      <AccessEntries
        withDocument
        entries={[
          entry(1, { wer: { art: "token", id: "t", name: "Buchhaltung", entzogen: true } }),
          entry(2, { wer: { art: "workflow", id: "w", name: "Senden", entzogen: false } }),
          entry(3, { dokument: { id: "d1", asn: 7, name: "Vertrag", geloescht: true } }),
        ]}
      />,
    );
    expect(html).toContain("API-Token „Buchhaltung“ (entzogen)");
    expect(html).toContain("Workflow „Senden“");
    expect(html).toContain("ASN 7 · gelöscht");
  });
});

it("sagt den anderen Personen, dass und wie lange protokolliert wird", () => {
  expect(renderToStaticMarkup(<AccessLogNotice days={14} />)).toMatch(
    /protokolliert, welche Dokumente .* nach 14 Tagen/,
  );
});
