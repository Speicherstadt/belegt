import { expect, it } from "vitest";
import type { MailView } from "../../shared/api/documents.ts";
import type { Quelle } from "../lib/api.ts";
import { returnTargets, suggestedTarget } from "./MailReturn.tsx";

const source = (id: string, benutzer: string, more: Partial<Quelle> = {}) =>
  ({ id, benutzer, host: "imap.example.org", aktiv: true, ablage: true, ...more }) as Quelle;
const mail = (an: string[]) => ({ von: "kunde@example.com", an, kopie: null }) as unknown as MailView;

it("bietet jedes aktive Postfach einmal an, auch bei mehreren Quellen, und keins, in das Belegt nicht schreiben darf", () => {
  const list = [
    source("1", "anna@example.org"),
    source("2", "anna@example.org"),
    source("3", "ben@example.org", { aktiv: false }),
    source("4", "anna@example.org", { host: "imap.example.com" }),
    source("5", "anna@example.org", { alleOrdner: true }),
    source("6", "nur-lesend@example.org", { ablage: false }),
  ];
  expect(returnTargets(list).map((q) => q.id)).toEqual(["1", "4"]);
});

it("wählt nur ein Postfach vor, das eindeutig ist", () => {
  const targets = [source("1", "anna@example.org"), source("2", "Ben@example.org")];
  expect(suggestedTarget(targets, mail(["ben@example.org"]))).toBe("2");
  expect(suggestedTarget(targets, mail(["ben@example.org", "anna@example.org"]))).toBe("");
  expect(suggestedTarget(targets, mail(["fremd@example.org"]))).toBe("");
  expect(suggestedTarget(targets.slice(0, 1), mail(["fremd@example.org"]))).toBe("1");
});
