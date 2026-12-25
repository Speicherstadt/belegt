import { leserSchliessen } from "./pdf/leser.ts";

/**
 * Beim Herunterfahren (SIGTERM von Docker, SIGINT im Terminal): Die Arbeitsprozesse der Leser für PDFs enden gleich mit,
 * finish räumt auf, danach endet der Prozess. Hängt finish, endet er nach graceMs trotzdem: Docker wartet 10 Sekunden und
 * bricht dann hart ab. Als erster Prozess im Container endet Bun ohne eigene Behandlung auf SIGTERM gar nicht.
 */
export function onShutdown(finish: () => Promise<unknown>, graceMs = 3_000): void {
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, async () => {
      leserSchliessen();
      await Promise.race([
        finish().catch((err) => console.error(`Beenden: ${err instanceof Error ? err.message : err}`)),
        Bun.sleep(graceMs),
      ]);
      process.exit(0);
    });
}
