import { statfs } from "node:fs/promises";
import type { StartTiles } from "../../shared/api/start.ts";
import { verarbeitungsstand } from "../inhalt/verarbeitung.ts";
import { listTiles, setTiles, startCounts, TilesInput } from "../start/start.ts";
import { type App, type AppEnvironment, akteur, heute } from "./common.ts";

/*
 * Startseite (server/start/): Zahlen je Rolle und die Kacheln aus gespeicherten Ansichten, je Zugang. Die Kacheln
 * wählt jede Rolle selbst (Ausnahme in server/http/zugang.ts); Programme mit Token haben keine Startseite.
 */
export function startRouten(app: App, umgebung: AppEnvironment) {
  app.get("/api/start", async (c) =>
    c.json(
      await startCounts(umgebung.db, c.get("nutzer"), {
        heute: heute(),
        eingangsordner: umgebung.inboxFolder,
        datentraeger: await datentraeger(umgebung.storageDirectory),
      }),
    ),
  );

  // Wie viel der Worker noch zu lesen hat; Inhaber und Steuerberatung (Mitarbeiter und Prüfer lehnt die Middleware ab)
  app.get("/api/verarbeitung", async (c) => c.json(await verarbeitungsstand(umgebung.db)));

  app.get("/api/start/kacheln", async (c) =>
    c.json({ ansichten: await listTiles(umgebung.db, c.get("nutzer")) } satisfies StartTiles),
  );

  app.put("/api/start/kacheln", async (c) => {
    const nutzer = c.get("nutzer");
    const eingabe = TilesInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "ansichten: bis zu 12 IDs" }, 400);
    const ok = await setTiles(umgebung.db, nutzer, eingabe.data.ansichten, akteur(nutzer));
    if (!ok) return c.json({ fehler: "Unbekannte Ansicht" }, 404);
    return c.json({ ansichten: await listTiles(umgebung.db, nutzer) } satisfies StartTiles);
  });
}

/** Größe und freier Platz des Datenträgers mit den Originalen; ohne Ordner (S3) oder bei einem Fehler keine Angabe */
async function datentraeger(ordner: string | undefined) {
  if (!ordner) return undefined;
  try {
    const s = await statfs(ordner);
    return { gesamt: s.blocks * s.bsize, frei: s.bavail * s.bsize };
  } catch {
    return undefined;
  }
}
