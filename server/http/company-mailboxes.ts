import type { CompanyMailboxes } from "../../shared/api/operations.ts";
import {
  CompanyAccessInput,
  loadCompanyMailboxes,
  removeCompanyAccess,
  saveCompanyAccess,
} from "../mail/company-access.ts";
import {
  ConnectInput,
  connectCompanyMailbox,
  markMailboxesSeen,
  SeenInput,
  syncCompanyMailboxes,
} from "../mail/company-mailboxes.ts";
import { type App, type AppUmgebung, akteur, Id, nurInhaber } from "./gemeinsam.ts";

const KEIN_SCHLUESSEL = { fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" };

/**
 * Alle Postfächer einer Firma (server/mail/company-access.ts). Alles nur für den Inhaber mit Sitzung, auch das Lesen: Die
 * Liste nennt jede Person der Firma. Das Geheimnis der App geht nur hinein.
 */
export function companyMailboxRoutes(app: App, umgebung: AppUmgebung) {
  const { db, schluessel, oeffnen, abfragen, pruefZeitMs: zeitMs } = umgebung;

  for (const pfad of ["/api/firmenzugang", "/api/firmenzugang/*", "/api/firmenpostfaecher/*"])
    app.use(pfad, async (c, next) => {
      if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
      return next();
    });

  app.get("/api/firmenzugang", async (c) => c.json((await loadCompanyMailboxes(db)) satisfies CompanyMailboxes));

  app.put("/api/firmenzugang", async (c) => {
    if (!schluessel || !oeffnen) return c.json(KEIN_SCHLUESSEL, 503);
    const eingabe = CompanyAccessInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success)
      return c.json(
        {
          fehler: "Ungültiger Zugang",
          details: eingabe.error.issues.map((i) => ({ path: i.path, message: i.message })),
        },
        400,
      );
    const r = await saveCompanyAccess(db, schluessel, eingabe.data, akteur(c.get("nutzer")), {
      oeffnen,
      abfragen,
      zeitMs,
    });
    if (r !== "ok" && "belegt" in r)
      return c.json(
        {
          fehler: `Eingetragen ist der Mandant „${r.belegt}“, und Postfächer daraus sind noch angebunden. Ist es derselbe, trag ihn genau so ein; für einen anderen entferne oder deaktiviere sie zuerst.`,
        },
        409,
      );
    if (r !== "ok") return c.json(r, 422);
    return c.json((await loadCompanyMailboxes(db)) satisfies CompanyMailboxes);
  });

  app.delete("/api/firmenzugang", async (c) => {
    const r = await removeCompanyAccess(db, akteur(c.get("nutzer")));
    if (r === "unbekannt") return c.json({ fehler: "Nicht gefunden" }, 404);
    if (r !== "entfernt")
      return c.json(
        { fehler: "Es sind noch Postfächer aus diesem Zugang angebunden. Entferne oder deaktiviere sie zuerst." },
        409,
      );
    return c.body(null, 204);
  });

  app.post("/api/firmenzugang/abgleichen", async (c) => {
    if (!schluessel) return c.json(KEIN_SCHLUESSEL, 503);
    const r = await syncCompanyMailboxes(db, schluessel, akteur(c.get("nutzer")), { abfragen });
    if (!r) return c.json({ fehler: "Nicht gefunden" }, 404);
    if (r.fehler) return c.json({ fehler: r.fehler }, 502);
    return c.json((await loadCompanyMailboxes(db)) satisfies CompanyMailboxes);
  });

  app.post("/api/firmenpostfaecher/gesehen", async (c) => {
    const eingabe = SeenInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "Ungültige Auswahl" }, 400);
    await markMailboxesSeen(db, eingabe.data.ids, akteur(c.get("nutzer")));
    return c.body(null, 204);
  });

  app.post("/api/firmenpostfaecher/:id/verbinden", async (c) => {
    if (!schluessel || !oeffnen) return c.json(KEIN_SCHLUESSEL, 503);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const eingabe = ConnectInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "Ordner: „alle“ oder eine Liste aus posteingang und gesendet" }, 400);
    const r = await connectCompanyMailbox(db, schluessel, id.data, eingabe.data.ordner, akteur(c.get("nutzer")), {
      oeffnen,
      abfragen,
      zeitMs,
    });
    if (!r) return c.json({ fehler: "Nicht gefunden" }, 404);
    if (r === "deaktiviert")
      return c.json({ fehler: "Schon angebunden, aber deaktiviert. Aktiviere es unter „Postfächer“." }, 409);
    return "fehler" in r ? c.json(r, 422) : c.json(r, 201);
  });
}
