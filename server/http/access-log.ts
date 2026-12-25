import type { Context } from "hono";
import { matchedRoutes } from "hono/route";
import { ACCESS_NOT_LOGGED, SAVED_NOT_LOGGED } from "../../shared/access-log.ts";
import {
  AccessFilter,
  AccessLogInput,
  accessorOf,
  CHANGE_SAVED,
  listAccesses,
  loadAccessLogSettings,
  NOT_LOGGED,
  recordAccesses,
  saveAccessLogSettings,
} from "../access-log/access-log.ts";
import { ROUTE_RULES } from "../access-log/routes.ts";
import { gibtEs } from "../ordnung/zuordnung.ts";
import { type App, type AppContext, type AppUmgebung, akteur, Id, nurInhaber } from "./gemeinsam.ts";

/** Ohne die fertige Antwort: Ihre Kopfzeilen (Dateiname) gehen nicht mit hinaus, ihr Strom endet */
async function replaceResponse(c: Context, fehler: string, status: 404 | 503, code?: string): Promise<void> {
  await c.res.body?.cancel().catch(() => {});
  c.res = undefined;
  c.res = c.json({ fehler, code }, status);
}
const withhold = (c: Context, saved = false) =>
  saved
    ? replaceResponse(c, CHANGE_SAVED, 503, SAVED_NOT_LOGGED)
    : replaceResponse(c, NOT_LOGGED, 503, ACCESS_NOT_LOGGED);

/** Das Muster der Route, die geantwortet hat: die erste passende, die keine Middleware ist (zip steht vor :id) */
const handledBy = (c: Context) => matchedRoutes(c).find((r) => r.method !== "ALL")?.path;

/** Ein Bild, das der Browser in der Vorschau anzeigt (?ansicht=1), ist wie die Seiten eines PDFs ein Öffnen */
const shownInline = (c: Context) => c.res.headers.get("content-disposition")?.startsWith("inline");

/**
 * Die eine Stelle, die Zugriffe über die Schnittstelle einträgt: nach der Route, wenn sie etwas liefert, und bevor es
 * hinausgeht. Abgelehnte Anfragen und HEAD liefern nichts.
 */
export function accessLogMiddleware(app: App, { db }: AppUmgebung) {
  app.use("/api/*", async (c, next) => {
    await next();
    // Ein Export trägt ein, bevor sein Strom beginnt; gelingt das nicht, gibt es ihn nicht
    if (c.error?.message === NOT_LOGGED) return withhold(c);
    if (!c.res.ok || c.req.method === "HEAD") return;
    const rule = ROUTE_RULES[`${c.req.method} ${handledBy(c)}`];
    if (!rule || "not" in rule) return;
    if (rule.documents === "reported") {
      if (!c.get("accessReported")) await withhold(c);
      return;
    }
    // Gilt für jede Route zu einem Dokument, auch eine, die selbst nicht nachsieht: Was es nicht gibt, ist 404
    const id = Id.safeParse(/^\/api\/dokumente\/([^/]+)/.exec(c.req.path)?.[1]);
    if (!id.success || !(await gibtEs(db, id.data))) return replaceResponse(c, "Nicht gefunden", 404);
    const kind = rule.kind === "original" && shownInline(c) ? "geoeffnet" : rule.kind;
    await recordAccesses(db, accessorOf(c.get("nutzer")), kind, [id.data]).catch(() => withhold(c, rule.saves));
  });
}

/** Für Routen, die selbst wissen, was gleich hinausgeht (documents: "reported"); bei HEAD ist das nichts */
export function accessReporter(c: AppContext, db: AppUmgebung["db"], kind: "zip" | "z3" | "zurueckgelegt") {
  c.set("accessReported", true);
  const who = accessorOf(c.get("nutzer"));
  return async (ids: string[]) => {
    if (c.req.method !== "HEAD") await recordAccesses(db, who, kind, ids);
  };
}

export function accessLogRoutes(app: App, { db }: AppUmgebung) {
  app.get("/api/zugriffsprotokoll", async (c) => {
    if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    return c.json(await loadAccessLogSettings(db));
  });

  app.put("/api/zugriffsprotokoll", async (c) => {
    if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const input = AccessLogInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "an (ja oder nein) und tage (1 bis 3650) angeben" }, 400);
    return c.json(await saveAccessLogSettings(db, input.data, akteur(c.get("nutzer"))));
  });

  app.get("/api/zugriffe", async (c) => {
    if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const filter = AccessFilter.safeParse(c.req.query());
    if (!filter.success) return c.json({ fehler: "Ungültiger Filter: dokument, wer, von, bis, seite" }, 400);
    return c.json(await listAccesses(db, filter.data));
  });
}
