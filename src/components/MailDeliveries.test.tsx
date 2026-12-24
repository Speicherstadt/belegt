import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import { documentKeys } from "../lib/keys.ts";
import { MailDeliveries } from "./MailDeliveries.tsx";

it("behält geladene Zustellungen, wenn nur das Nachladen scheitert", async () => {
  const c = new QueryClient();
  const key = documentKeys.deliveries("x");
  c.setQueryData(key, [
    {
      id: "1",
      dokumentId: "x",
      umschlagVon: "a@example.org",
      umschlagAn: ["bcc@example.org"],
      zugestelltAm: "2026-01-01T00:00:00Z",
    },
  ]);
  await c.fetchQuery({ queryKey: key, retry: false, queryFn: () => Promise.reject(new Error("weg")) }).catch(() => {});
  const html = renderToString(
    <QueryClientProvider client={c}>
      <MailDeliveries dokumentId="x" />
    </QueryClientProvider>,
  );
  expect(html).toContain("bcc@example.org");
});
