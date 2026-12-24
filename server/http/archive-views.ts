import {
  createView,
  deleteView,
  isNameTaken,
  listViews,
  setViewOrder,
  updateView,
  ViewChange,
  ViewInput,
  ViewOrder,
} from "../archive-views/archive-views.ts";
import { type App, type AppUmgebung, akteur, Id } from "./gemeinsam.ts";

/*
 * Gespeicherte Ansichten des Archivs, je Zugang (server/archive-views/). Anlegen, ändern und löschen dürfen alle
 * Rollen ihre eigenen (Ausnahme in server/http/zugang.ts); „für alle“ nur der Inhaber.
 */
export function archiveViewRoutes(app: App, environment: AppUmgebung) {
  const NAME_TAKEN = { fehler: "Eine Ansicht mit diesem Namen gibt es schon" };

  app.get("/api/ansichten", async (c) => c.json(await listViews(environment.db, c.get("nutzer"))));

  app.post("/api/ansichten", async (c) => {
    const user = c.get("nutzer");
    const input = ViewInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "name (1 bis 100 Zeichen) und parameter angeben" }, 400);
    if (input.data.fuerAlle && user.role !== "inhaber")
      return c.json({ fehler: "Für alle freigeben darf nur der Inhaber" }, 403);
    try {
      return c.json(await createView(environment.db, user, input.data, akteur(user)), 201);
    } catch (err) {
      if (isNameTaken(err)) return c.json(NAME_TAKEN, 409);
      throw err;
    }
  });

  // Vor /:id, sonst nähme Hono „reihenfolge“ als ID
  app.post("/api/ansichten/reihenfolge", async (c) => {
    const user = c.get("nutzer");
    const input = ViewOrder.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "ids angeben" }, 400);
    const ok = await setViewOrder(environment.db, user, input.data.ids, akteur(user));
    return ok ? c.json({ ok: true }) : c.json({ fehler: "Nur eigene Ansichten lassen sich ordnen" }, 404);
  });

  app.patch("/api/ansichten/:id", async (c) => {
    const user = c.get("nutzer");
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const input = ViewChange.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "Ungültige Änderung" }, 400);
    if (input.data.fuerAlle && user.role !== "inhaber")
      return c.json({ fehler: "Für alle freigeben darf nur der Inhaber" }, 403);
    try {
      const view = await updateView(environment.db, user, id.data, input.data, akteur(user));
      return view ? c.json(view) : c.json({ fehler: "Nicht gefunden" }, 404);
    } catch (err) {
      if (isNameTaken(err)) return c.json(NAME_TAKEN, 409);
      throw err;
    }
  });

  app.delete("/api/ansichten/:id", async (c) => {
    const user = c.get("nutzer");
    const id = Id.safeParse(c.req.param("id"));
    const ok = id.success && (await deleteView(environment.db, user, id.data, akteur(user)));
    return ok ? c.json({ ok: true }) : c.json({ fehler: "Nicht gefunden" }, 404);
  });
}
