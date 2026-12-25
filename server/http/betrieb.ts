import type { Health } from "../../shared/api/health.ts";
import { zugriffLesen } from "../db/rollen.ts";
import { backupState } from "../operations/backup.ts";
import { loadVersionCheck, saveVersionCheck, VersionCheckInput } from "../version-check/version-check.ts";
import { type App, type AppUmgebung, akteur, nurInhaber } from "./gemeinsam.ts";

/*
 * Betrieb: wirksame Rechte der Datenbankanmeldung (docs/betrieb.md#getrennte-datenbankrollen) und Stand der Sicherung
 * (docs/betrieb.md#sichern). Lesen dürfen Inhaber und Steuerberatung; Mitarbeiter, Prüfer und Tokens nicht (Listen
 * in server/zugang/). Den Hinweis auf neue Versionen (docs/betrieb.md#neue-version) sieht und schaltet nur der Inhaber.
 */
export function betriebRouten(app: App, umgebung: AppUmgebung) {
  app.get("/api/betrieb", async (c) => {
    const [datenbank, backup] = await Promise.all([zugriffLesen(umgebung.db.$client), backupState(umgebung.db)]);
    return c.json({ datenbank, backup } satisfies Health);
  });

  app.get("/api/versionspruefung", async (c) => {
    if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    return c.json(await loadVersionCheck(umgebung.db));
  });

  app.put("/api/versionspruefung", async (c) => {
    if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const input = VersionCheckInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "an (ja oder nein) angeben" }, 400);
    return c.json(await saveVersionCheck(umgebung.db, input.data.an, akteur(c.get("nutzer"))));
  });
}
