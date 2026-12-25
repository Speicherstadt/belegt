import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Role } from "../../shared/roles.ts";
import { accessKeys, documentKeys } from "../lib/keys.ts";
import { OpenDeletions } from "./OpenDeletions.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const ICH = "anna@example.org";
const HINWEIS = "Deinen eigenen Antrag kannst du nicht bestätigen, und sonst darf es hier niemand.";

function render(
  konten: { email: string; rolle: Role; entzogenAm?: string }[],
  { von = ICH, bestaetigtAm = null as string | null, role = "inhaber" as Role } = {},
) {
  const client = new QueryClient();
  client.setQueryData(accessKeys.me, { id: "1", email: ICH, role });
  client.setQueryData(accessKeys.accesses, { zugaenge: konten, einladungen: [] });
  client.setQueryData(documentKeys.deletions, [
    {
      id: "l1",
      dokumentId: "d1",
      dateiname: "Beleg.pdf",
      beantragtVon: `nutzer:${von}`,
      beantragtAm: "2026-12-25T10:00:00.000Z",
      bestaetigtVon: null,
      bestaetigtAm,
    },
  ]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <OpenDeletions />
    </QueryClientProvider>,
  );
}

describe("Offene Löschungen, wenn man allein arbeitet", () => {
  const ich = { email: ICH, rolle: "inhaber" as const };

  it("nennt den Weg zu einer zweiten Person, wenn es keine gibt, die bestätigen darf", () => {
    const html = render([ich, { email: "p@example.org", rolle: "pruefer" }]);
    expect(html).toContain(HINWEIS);
    expect(html).toContain('href="/zugaenge"');
    // Wem der Zugang entzogen ist, der bestätigt nichts mehr
    expect(render([ich, { email: "s@example.org", rolle: "steuerberatung", entzogenAm: "2026-01-01" }])).toContain(
      HINWEIS,
    );
  });

  it("schweigt, wenn jemand bestätigen kann oder nichts offen ist", () => {
    expect(render([ich, { email: "s@example.org", rolle: "steuerberatung" }])).not.toContain(HINWEIS);
    expect(render([ich], { von: "frueher@example.org" })).not.toContain(HINWEIS);
    expect(render([ich], { bestaetigtAm: "2026-12-25T11:00:00.000Z" })).not.toContain(HINWEIS);
    expect(render([ich], { role: "steuerberatung" })).not.toContain(HINWEIS);
  });
});
