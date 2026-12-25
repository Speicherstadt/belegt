import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  accessKeys,
  accountKeys,
  auditKeys,
  documentKeys,
  mailboxKeys,
  operationKeys,
  organizationKeys,
  paperlessKeys,
  retentionKeys,
  startKeys,
  workflowKeys,
} from "./keys.ts";

describe("Query-Keys", () => {
  // Die Arrays sind abgeschrieben, nicht berechnet: Sie bestimmen, wer sich den Cache teilt und was eine Invalidierung trifft
  it.each<[string, readonly unknown[], unknown[]]>([
    ["accesses", accessKeys.accesses, ["zugaenge"]],
    ["tokens", accessKeys.tokens, ["tokens"]],
    ["me", accessKeys.me, ["ich"]],
    ["invitation", accessKeys.invitation("t1"), ["einladung", "t1"]],
    ["access log", accessKeys.accessLog, ["zugriffsprotokoll"]],
    ["accesses of all documents", accessKeys.log, ["zugriffe"]],
    ["access list", accessKeys.accessList({ wer: "u1" }), ["zugriffe", { wer: "u1" }]],
    ["account", accountKeys.account, ["konto"]],
    ["linked accounts", accountKeys.linkedAccounts, ["konten"]],
    ["two factor", accountKeys.twoFactorPolicy, ["zwei-faktor"]],
    ["document lists", documentKeys.lists, ["dokumente"]],
    [
      "document list",
      documentKeys.list("miete", "alle", "tag=1", 2, 25, "frist"),
      ["dokumente", "miete", "alle", "tag=1", 2, 25, "frist"],
    ],
    ["quick search", documentKeys.quickSearch("miete"), ["schnellsuche", "miete"]],
    ["document", documentKeys.detail("d1"), ["dokument", "d1"]],
    ["history", documentKeys.history("d1"), ["verlauf", "d1"]],
    ["content", documentKeys.content("d1"), ["inhalt", "d1"]],
    ["derivations", documentKeys.derivations("d1"), ["ableitungen", "d1"]],
    ["pages", documentKeys.pages("d1"), ["seiten", "d1"]],
    ["mail", documentKeys.mail("d1"), ["mail", "d1"]],
    ["notes", documentKeys.notes("d1"), ["notizen", "d1"]],
    ["links", documentKeys.links("d1"), ["links", "d1"]],
    ["forwardings", documentKeys.forwardings("d1"), ["weitergaben", "d1"]],
    ["similar", documentKeys.similar("d1"), ["aehnliche", "d1"]],
    ["suggestion", documentKeys.suggestion("d1"), ["vorschlag", "d1"]],
    ["deletions", documentKeys.deletions, ["loeschungen"]],
    ["processing", documentKeys.processing, ["verarbeitung"]],
    ["shared files", documentKeys.sharedFiles, ["geteilt"]],
    ["tags", organizationKeys.tags, ["tags"]],
    ["correspondents", organizationKeys.correspondents, ["korrespondenten"]],
    ["document types", organizationKeys.documentTypes, ["dokumenttypen"]],
    ["fields", organizationKeys.fields, ["felder"]],
    ["rules", organizationKeys.rules, ["regeln"]],
    ["retention templates", retentionKeys.templates, ["fristvorlagen"]],
    [
      "retention preview",
      retentionKeys.preview("freiwillig", "2026-03-12", "2030-01-01"),
      ["fristvorschau", "freiwillig", "2026-03-12", "2030-01-01"],
    ],
    [
      "retention preview without end",
      retentionKeys.preview("beleg", "2026-03-12", ""),
      ["fristvorschau", "beleg", "2026-03-12", ""],
    ],
    ["holds", retentionKeys.holds, ["sperren"]],
    ["overview", retentionKeys.overview, ["uebersicht"]],
    ["chain", auditKeys.chain, ["kette"]],
    ["audit", auditKeys.audit(true), ["pruefung", true]],
    ["timestamps", auditKeys.timestamps, ["zeitstempel"]],
    ["mailboxes", mailboxKeys.mailboxes, ["quellen"]],
    ["mailbox actions", mailboxKeys.actions("q1"), ["quelle-aktionen", "q1"]],
    ["mailbox folders", mailboxKeys.folders("q1"), ["quelle-ordner", "q1"]],
    ["oauth providers", mailboxKeys.oauthProviders, ["oauth"]],
    ["paperless sources", paperlessKeys.sources, ["paperless-quellen"]],
    ["imports", paperlessKeys.imports, ["importe"]],
    ["import errors", paperlessKeys.errors("l1", 3), ["import-fehler", "l1", 3]],
    ["import mappings", paperlessKeys.mappings, ["import-zuordnungen"]],
    ["status", operationKeys.status, ["status"]],
    ["health", operationKeys.health, ["betrieb"]],
    ["settings", operationKeys.settings, ["einstellungen"]],
    ["procedure documentation", operationKeys.procedureDocumentation, ["verfahrensdoku"]],
    ["notifications", operationKeys.notifications, ["benachrichtigungen"]],
    ["webhooks", operationKeys.webhooks, ["webhooks"]],
    ["start", startKeys.start, ["start"]],
    ["views", startKeys.views, ["ansichten"]],
    ["tiles", startKeys.tiles, ["startKacheln"]],
    ["workflows", workflowKeys.workflows, ["workflows"]],
    ["workflow runs", workflowKeys.runs, ["workflowLaeufe"]],
  ])("%s", (_, key, expected) => {
    expect(key).toStrictEqual(expected);
  });

  const invalidated = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;

  it("der Präfix der Listen trifft jede Listenvariante, aber nicht das einzelne Dokument", async () => {
    const client = new QueryClient();
    const inbox = ["dokumente", "", "offen", "", 1, 1, "neu"];
    const search = ["dokumente", "miete", "alle", "", 2, 25, "frist"];
    for (const key of [inbox, search, ["dokument", "d1"], ["schnellsuche", "miete"]]) client.setQueryData(key, {});
    await client.invalidateQueries({ queryKey: documentKeys.lists });
    expect(invalidated(client, inbox)).toBe(true);
    expect(invalidated(client, search)).toBe(true);
    expect(invalidated(client, ["dokument", "d1"])).toBe(false);
    expect(invalidated(client, ["schnellsuche", "miete"])).toBe(false);
  });

  it("der Verlauf eines Dokuments lässt den eines anderen stehen", async () => {
    const client = new QueryClient();
    for (const id of ["d1", "d2"]) client.setQueryData(["verlauf", id], {});
    await client.invalidateQueries({ queryKey: documentKeys.history("d1") });
    expect(invalidated(client, ["verlauf", "d1"])).toBe(true);
    expect(invalidated(client, ["verlauf", "d2"])).toBe(false);
  });
});
