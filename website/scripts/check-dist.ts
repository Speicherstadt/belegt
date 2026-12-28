/**
 * Prüft die gebaute Website; was geprüft wird, steht in @speicherstadt/docs/check: Links und Anker, die Angaben für
 * Suchmaschinen, noindex nur auf 404, Markdown, das als Text stehen blieb (auch Listen), das Datum unter jeder Seite,
 * keine fremden Schriften. Hier stehen die Regeln, die nur Belegt hat.
 */
import { join } from "node:path";
import { runCheck } from "@speicherstadt/docs/check";
import { LANGUAGES, SITE } from "../src/site.ts";

await runCheck(join(import.meta.dirname, "../dist"), {
  site: SITE,
  languages: Object.keys(LANGUAGES),
  // Die Demo legt .github/workflows/docs.yml erst nach dem Build dazu
  later: ["/demo/"],
  everywhere: ["teufel-it.de/de/impressum/", "speicherstadt.org/datenschutz/"],
  required: [["index.html", "application/ld+json"]],
});
