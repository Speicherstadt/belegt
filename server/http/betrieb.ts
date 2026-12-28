import type { Health } from "../../shared/api/health.ts";
import { readDatabaseAccess } from "../db/permissions.ts";
import { backupState } from "../operations/backup.ts";
import { loadVersionCheck, saveVersionCheck, VersionCheckInput } from "../version-check/version-check.ts";
import { type App, type AppEnvironment, akteur, isOwner } from "./common.ts";

/*
 * Betrieb: wirksame Rechte der Datenbankanmeldung (docs/absicherung.md#getrennte-datenbankrollen) und Stand der Sicherung
 * (docs/sicherung.md#sichern). Lesen dürfen Inhaber und Steuerberatung; Mitarbeiter, Prüfer und Tokens nicht (Listen
 * in server/access/). Den Hinweis auf neue Versionen (docs/update.md#neue-version) sieht und schaltet nur der Inhaber.
 */
export function betriebRouten(app: App, umgebung: AppEnvironment) {
  app.get("/api/betrieb", async (c) => {
    const [datenbank, backup] = await Promise.all([readDatabaseAccess(umgebung.db.$client), backupState(umgebung.db)]);
    return c.json({ datenbank, backup } satisfies Health);
  });

  app.get("/api/versionspruefung", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    return c.json(await loadVersionCheck(umgebung.db));
  });

  app.put("/api/versionspruefung", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const input = VersionCheckInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "an (ja oder nein) angeben" }, 400);
    return c.json(await saveVersionCheck(umgebung.db, input.data.an, akteur(c.get("nutzer"))));
  });
}
