import type { NewWebhook } from "../../shared/api/operations.ts";
import { mcpEndpunkt } from "../mcp/protokoll.ts";
import {
  aendern,
  aktivSetzen,
  anlegen,
  entfernen,
  listen,
  WebhookAenderung,
  WebhookEingabe,
} from "../webhooks/webhooks.ts";
import { type App, type AppEnvironment, akteur, Id, isOwner } from "./common.ts";

/** Webhooks verwaltet nur der Inhaber; das Geheimnis gibt es einmal beim Anlegen */
export function schnittstelleRouten(app: App, umgebung: AppEnvironment) {
  // MCP für KI-Assistenten, zustandslos (@speicherstadt/mcp prüft Origin, Methode, Größe und JSON-RPC)
  const mcp = mcpEndpunkt(umgebung, new URL(umgebung.auth.options.baseURL as string).origin);
  app.on(["GET", "POST", "DELETE"], "/api/mcp", (c) => mcp(c.req.raw, c.get("nutzer")));

  app.get("/api/webhooks", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    return c.json(await listen(umgebung.db));
  });

  app.post("/api/webhooks", async (c) => {
    if (!umgebung.encryptionKey) return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    const eingabe = WebhookEingabe.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "name, url (http oder https) und arten angeben" }, 400);
    const { webhook, geheimnis } = await anlegen(
      umgebung.db,
      umgebung.encryptionKey,
      eingabe.data,
      akteur(c.get("nutzer")),
    );
    return c.json({ ...webhook, geheimnis } satisfies NewWebhook, 201);
  });

  // Ändern und Entfernen wie die Aktionen im Postfach: nur der Inhaber mit Sitzung; das Geheimnis bleibt
  app.patch("/api/webhooks/:id", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const eingabe = WebhookAenderung.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success)
      return c.json({ fehler: "name, url (http oder https) und arten angeben, mindestens eines" }, 400);
    const w = await aendern(umgebung.db, id.data, eingabe.data, akteur(c.get("nutzer")));
    return w ? c.json(w) : c.json({ fehler: "Nicht gefunden" }, 404);
  });

  app.delete("/api/webhooks/:id", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    const r = id.success ? await entfernen(umgebung.db, id.data, akteur(c.get("nutzer"))) : "unbekannt";
    if (r === "unbekannt") return c.json({ fehler: "Nicht gefunden" }, 404);
    if (r === "protokoll")
      return c.json(
        {
          fehler:
            "Dieser Webhook hat schon Zustellungen im Protokoll, das sich nicht löschen lässt. Deaktivieren statt Entfernen.",
        },
        409,
      );
    return c.body(null, 204);
  });

  for (const [pfad, aktiv] of [
    ["aktivieren", true],
    ["deaktivieren", false],
  ] as const) {
    app.post(`/api/webhooks/:id/${pfad}`, async (c) => {
      const id = Id.safeParse(c.req.param("id"));
      const w = id.success ? await aktivSetzen(umgebung.db, id.data, aktiv, akteur(c.get("nutzer"))) : null;
      return w ? c.json(w) : c.json({ fehler: "Nicht gefunden" }, 404);
    });
  }
}
