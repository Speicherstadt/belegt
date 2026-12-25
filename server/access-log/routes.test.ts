import { describe, expect, it } from "vitest";
import { WERKZEUGE } from "../mcp/werkzeuge.ts";
import { registeredRoutes } from "../test-routes.ts";
import { ROUTE_RULES } from "./routes.ts";

/*
 * Jede Route, die lesen lässt, ist eingeordnet: entweder in ROUTE_RULES, weil sie etwas aus einem Dokument herausgibt,
 * oder hier, weil sie das nicht tut. Kommt eine dazu, schlägt der Test fehl, bis jemand darüber entschieden hat; sonst
 * fehlte sie still im Zugriffsprotokoll.
 */
const WITHOUT_DOCUMENTS = [
  "/healthz",
  "/*",
  "/api/auth/*",
  "/api/openapi.json",
  "/api/status",
  "/api/einladung/:token",
  "/api/ich",
  "/api/konto",
  "/api/zwei-faktor",
  "/api/zugaenge",
  "/api/tokens",
  "/api/zugriffsprotokoll",
  "/api/zugriffe",
  "/api/trennblatt.pdf",
  "/api/ansichten",
  "/api/start",
  "/api/start/kacheln",
  "/api/verarbeitung",
  "/api/tags",
  "/api/dokumenttypen",
  "/api/korrespondenten",
  "/api/felder",
  "/api/loeschungen",
  "/api/fristvorlagen",
  "/api/sperren",
  "/api/fristen/uebersicht",
  "/api/fristen/vorschau",
  "/api/workflows",
  "/api/workflows/laeufe",
  "/api/regeln",
  "/api/quellen",
  "/api/quellen/:id/ordner",
  "/api/quellen/:id/abgerufene-ordner",
  "/api/quellen/:id/aktionen",
  "/api/einstellungen",
  "/api/verfahrensdoku",
  "/api/zeitstempel",
  "/api/zeitstempel/:id/token",
  "/api/pruefung",
  "/api/kette",
  "/api/betrieb",
  "/api/benachrichtigungen",
  "/api/webhooks",
  "/api/firmenzugang",
  "/api/oauth",
  "/api/oauth/:anbieter/start",
  "/api/oauth/rueckkehr",
  "/api/paperless/quellen",
  "/api/paperless/importe",
  "/api/paperless/importe/:id/fehler",
  "/api/paperless/zuordnungen",
].map((path) => `GET ${path}`);

/** Alles, was liest, und alles unter den Dokumenten, auch wenn es schreibt */
const mustBeClassified = (route: string) => route.startsWith("GET ") || / \/api\/(dokumente|mcp)(\/|$)/.test(route);

describe("Zugriffsprotokoll und Routen", () => {
  it("ordnet jede Route ein, die etwas aus einem Dokument herausgeben kann", () => {
    const known = new Set([...Object.keys(ROUTE_RULES), ...WITHOUT_DOCUMENTS]);
    const registered = registeredRoutes();
    expect({
      neu: registered.filter((r) => mustBeClassified(r) && !known.has(r)),
      weg: [...known].filter((r) => !registered.includes(r)),
    }).toEqual({ neu: [], weg: [] });
  });

  it("findet das Dokument einer Route mit einem Dokument in ihrem Pfad", () => {
    for (const [route, rule] of Object.entries(ROUTE_RULES))
      if ("documents" in rule && rule.documents === "path") expect(route).toMatch(/ \/api\/dokumente\/:id(\/|$)/);
  });

  it("zählt bei MCP nur Werkzeuge, die ein Dokument über seine id lesen", () => {
    const counting = WERKZEUGE.filter((w) => w.accesses);
    expect(counting.map((w) => w.name)).toEqual(["dokument_lesen", "dokument_text", "notizen_lesen"]);
    for (const w of WERKZEUGE) {
      if (w.accesses) expect(w.eingabe.shape).toHaveProperty("id");
      // Lesende Werkzeuge mit id geben immer etwas aus dem Dokument heraus
      if (!w.schreibt && "id" in w.eingabe.shape) expect(w.accesses, w.name).toBe(true);
    }
  });
});
