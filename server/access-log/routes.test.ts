import { describe, expect, it } from "vitest";
import { WERKZEUGE } from "../mcp/werkzeuge.ts";
import { registeredRoutes } from "../test-routes.ts";
import { ROUTE_RULES } from "./routes.ts";

/*
 * Jede Route ist eingeordnet, auch die schreibenden, denn auch ihre Antwort kann etwas aus einem Dokument enthalten:
 * entweder in ROUTE_RULES, weil sie zu einem Dokument gehört, oder hier, weil sie nichts daraus herausgibt. Kommt eine dazu, schlägt der Test fehl, bis jemand darüber entschieden hat; sonst
 * fehlte sie still im Zugriffsprotokoll.
 */
const READS_WITHOUT_DOCUMENTS = [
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
  "/api/versionspruefung",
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

/** Antworten nur mit dem, was sie geändert haben: Zugänge, Einstellungen, Ordnung, Abläufe, IDs neuer Dokumente */
const WRITES_WITHOUT_DOCUMENTS = [
  "POST /api/auth/*",
  "POST /api/einladungen",
  "POST /api/einladungen/:id/zurueckziehen",
  "PATCH /api/zugaenge/:id",
  "POST /api/zugaenge/:id/entziehen",
  "POST /api/tokens",
  "POST /api/tokens/:id/widerrufen",
  "PUT /api/zugriffsprotokoll",
  "PUT /api/versionspruefung",
  "POST /api/konto/qr",
  "PUT /api/zwei-faktor",
  "POST /api/zugaenge/:id/zwei-faktor-zuruecksetzen",
  "POST /api/zugaenge/:id/passwort-zuruecksetzen",
  "POST /api/passwort/:token",
  "POST /api/loeschungen/:id/bestaetigen",
  "DELETE /api/loeschungen/:id",
  "POST /api/sperren",
  "POST /api/sperren/:id/aufheben",
  "POST /api/ansichten",
  "POST /api/ansichten/reihenfolge",
  "PATCH /api/ansichten/:id",
  "DELETE /api/ansichten/:id",
  "PUT /api/start/kacheln",
  "POST /api/workflows",
  "POST /api/workflows/reihenfolge",
  "POST /api/workflows/:id/:schalter{aktivieren|deaktivieren}",
  "DELETE /api/workflows/:id",
  "POST /api/fristvorlagen",
  "DELETE /api/fristvorlagen/:id",
  "POST /api/tags",
  "PATCH /api/tags/:id",
  "DELETE /api/tags/:id",
  "POST /api/dokumenttypen",
  "PATCH /api/dokumenttypen/:id",
  "DELETE /api/dokumenttypen/:id",
  "POST /api/korrespondenten",
  "PATCH /api/korrespondenten/:id",
  "DELETE /api/korrespondenten/:id",
  "POST /api/korrespondenten/:id/zusammenfuehren",
  "POST /api/felder",
  "PATCH /api/felder/:id",
  "DELETE /api/felder/:id",
  "POST /api/mails",
  "POST /api/regeln",
  "POST /api/regeln/:id/:schalter{aktivieren|deaktivieren}",
  "POST /api/quellen",
  "PATCH /api/quellen/:id",
  "DELETE /api/quellen/:id",
  "POST /api/quellen/:id/abrufen",
  "POST /api/quellen/:id/aktion",
  "POST /api/quellen/:id/:schalter{aktivieren|deaktivieren}",
  "PUT /api/firmenzugang",
  "DELETE /api/firmenzugang",
  "POST /api/firmenzugang/abgleichen",
  "POST /api/firmenpostfaecher/gesehen",
  "POST /api/firmenpostfaecher/:id/verbinden",
  "POST /api/einstellungen",
  "POST /api/kette/pruefen",
  "PUT /api/benachrichtigungen",
  "POST /api/benachrichtigungen/test",
  "POST /api/webhooks",
  "PATCH /api/webhooks/:id",
  "DELETE /api/webhooks/:id",
  "POST /api/webhooks/:id/aktivieren",
  "POST /api/webhooks/:id/deaktivieren",
  "POST /api/paperless/quellen",
  "POST /api/paperless/quellen/:id/starten",
  "POST /api/paperless/export",
  "POST /api/paperless/importe/:id/abbrechen",
  "POST /api/paperless/zuordnungen",
  "DELETE /api/paperless/zuordnungen/:id",
  "POST /teilen",
];

describe("Zugriffsprotokoll und Routen", () => {
  it("ordnet jede Route mit jeder Methode ein", () => {
    const known = new Set([...Object.keys(ROUTE_RULES), ...READS_WITHOUT_DOCUMENTS, ...WRITES_WITHOUT_DOCUMENTS]);
    const registered = registeredRoutes();
    expect({
      neu: registered.filter((r) => !known.has(r)),
      weg: [...known].filter((r) => !registered.includes(r)),
    }).toEqual({ neu: [], weg: [] });
  });

  it("findet das Dokument einer Route mit einem Dokument in ihrem Pfad", () => {
    for (const [route, rule] of Object.entries(ROUTE_RULES))
      if ("documents" in rule && rule.documents === "path") expect(route).toMatch(/ \/api\/dokumente\/:id(\/|$)/);
  });

  it("zählt bei MCP nur Werkzeuge, die etwas aus dem Dokument ihrer id herausgeben", () => {
    const counting = WERKZEUGE.filter((w) => w.accesses);
    expect(counting.map((w) => w.name)).toEqual([
      "dokument_lesen",
      "dokument_text",
      "notizen_lesen",
      "dokument_ordnen",
    ]);
    for (const w of WERKZEUGE) {
      if (w.accesses) expect(w.eingabe.shape).toHaveProperty("id");
      // Lesende Werkzeuge mit id geben immer etwas aus dem Dokument heraus
      if (!w.schreibt && "id" in w.eingabe.shape) expect(w.accesses, w.name).toBe(true);
    }
  });
});
