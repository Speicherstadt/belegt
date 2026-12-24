import { statfs } from "node:fs/promises";
import type { StartTiles } from "../../shared/api/start.ts";
import { verarbeitungsstand } from "../inhalt/verarbeitung.ts";
import { listTiles, setTiles, startCounts, TilesInput } from "../start/start.ts";
import { type App, type AppUmgebung, akteur as actorOf, heute as todayInBerlin } from "./gemeinsam.ts";

/*
 * Startseite (server/start/): Zahlen je Rolle und die Kacheln aus gespeicherten Ansichten, je Zugang. Die Kacheln
 * wählt jede Rolle selbst (Ausnahme in server/http/zugang.ts); Programme mit Token haben keine Startseite.
 */
export function startRoutes(app: App, environment: AppUmgebung) {
  app.get("/api/start", async (c) =>
    c.json(
      await startCounts(environment.db, c.get("nutzer"), {
        today: todayInBerlin(),
        inboxFolder: environment.eingangsordner,
        disk: await readDiskSpace(environment.speicherOrdner),
      }),
    ),
  );

  // Wie viel der Worker noch zu lesen hat; Inhaber und Steuerberatung (Mitarbeiter und Prüfer lehnt die Middleware ab)
  app.get("/api/verarbeitung", async (c) => c.json(await verarbeitungsstand(environment.db)));

  app.get("/api/start/kacheln", async (c) =>
    c.json({ ansichten: await listTiles(environment.db, c.get("nutzer")) } satisfies StartTiles),
  );

  app.put("/api/start/kacheln", async (c) => {
    const user = c.get("nutzer");
    const input = TilesInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "ansichten: bis zu 12 IDs" }, 400);
    const ok = await setTiles(environment.db, user, input.data.ansichten, actorOf(user));
    if (!ok) return c.json({ fehler: "Unbekannte Ansicht" }, 404);
    return c.json({ ansichten: await listTiles(environment.db, user) } satisfies StartTiles);
  });
}

/** Größe und freier Platz des Datenträgers mit den Originalen; ohne Ordner (S3) oder bei einem Fehler keine Angabe */
async function readDiskSpace(folder: string | undefined) {
  if (!folder) return undefined;
  try {
    const stats = await statfs(folder);
    return { gesamt: stats.blocks * stats.bsize, frei: stats.bavail * stats.bsize };
  } catch {
    return undefined;
  }
}
