import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { MailView } from "../../shared/api/documents.ts";
import type { Quelle } from "../lib/api.ts";
import { BccWarning, ReturnResult, returnTargets, suggestedTarget } from "./MailReturn.tsx";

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

it("warnt vor Blindkopien als Meldung und verlangt ein Häkchen, das nicht vorgewählt ist", () => {
  const html = renderToStaticMarkup(<BccWarning />);
  expect(html).toContain('role="alert"');
  expect(html).toContain("Achtung, Blindkopien (BCC)");
  expect(html).toContain("Wer dieses Postfach liest, kann sie dort sehen.");
  const [checkbox] = /<input[^>]*>/.exec(html)!;
  expect(checkbox).toContain('name="blindkopien"');
  expect(checkbox).toContain('type="checkbox"');
  expect(checkbox).toContain("required");
  expect(checkbox).not.toContain("checked");
  // Der Text gehört zum Kästchen, damit ein Vorleseprogramm ihn dazu nennt
  expect(html).toMatch(/<label[^>]*><input[^>]*>Mir ist das bewusst, trotzdem zurücklegen<\/label>/);
});

it("sagt bei einer Mail, die nur gleich aussieht, was Belegt verglichen hat", () => {
  const result = { ergebnis: "vorhanden", postfach: "anna@example.org", ordner: "Aus dem Archiv" } as const;
  const html = renderToStaticMarkup(<ReturnResult result={{ ...result, unveraendert: null }} />);
  expect(html).toContain(
    "Belegt hat Message-ID, Absender, Empfänger, Reply-To, Betreff, Datum, Text, HTML und Anhänge",
  );
  // Auch wahr, wenn JMAP sie eben erst zusätzlich in den Ordner aufgenommen hat
  expect(html).toContain("Die Mail liegt in „Aus dem Archiv“");
  expect(html).not.toContain("lag schon");
  expect(renderToStaticMarkup(<ReturnResult result={{ ...result, unveraendert: true }} />)).not.toContain("verglichen");
});
