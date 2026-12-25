import type { App, AppUmgebung } from "./gemeinsam.ts";

/** So lange wartet Bun, wenn nichts anderes gesetzt ist */
const BUN_IDLE_SECONDS = 10;

/**
 * Anfragen, die bei einem großen Archiv oder einem langsamen Postfach oder Speicher länger als 10 Sekunden nichts
 * senden. So lange wartet Bun ohne Inhalt der Anfrage höchstens und trennt dann die Verbindung (server/index.ts).
 * Anfragen mit Inhalt (Hochladen, Mail-Import, Sammelbearbeitung) trennt Bun nach dem Einlesen nicht mehr; für sie
 * bleibt die Grenze, damit ein stockender Upload endet.
 */
const LONG_REQUESTS = [
  ["GET", "/api/pruefung"],
  ["GET", "/api/verfahrensdoku"],
  ["POST", "/api/kette/pruefen"],
  ["GET", "/api/export"],
  ["GET", "/api/dokumente/zip"],
  ["GET", "/api/dokumente/:id/datei"],
  ["GET", "/api/dokumente/:id/enthaltene-mail"],
  ["GET", "/api/dokumente/:id/seiten"],
  ["GET", "/api/dokumente/:id/seiten/:nr"],
  ["GET", "/api/dokumente/:id/seiten/:nr/text"],
  ["GET", "/api/dokumente/:id/suche"],
  ["POST", "/api/loeschungen/:id/bestaetigen"],
  ["POST", "/api/quellen/:id/abrufen"],
  ["GET", "/api/quellen/:id/ordner"],
  ["POST", "/api/firmenzugang/abgleichen"],
] as const;

/** Diese senden ihre Antwort Stück für Stück, auch dazwischen kann es dauern */
const STREAMED: ReadonlySet<string> = new Set(["/api/export", "/api/dokumente/zip", "/api/dokumente/:id/datei"]);

/**
 * Meldet die langen Anfragen an longRequest; nach zugangPruefen, damit nur Angemeldete eine Verbindung offen halten.
 * Ist die Antwort fertig, gilt wieder die Grenze von Bun, sonst bliebe die ruhende Verbindung danach offen.
 */
export function longRequestMiddleware(app: App, { longRequest }: AppUmgebung) {
  if (!longRequest) return;
  for (const [method, path] of LONG_REQUESTS)
    app.on(method, path, async (c, next) => {
      if (c.req.raw.body) return next();
      longRequest(c.req.raw, 0);
      await next();
      if (!STREAMED.has(path)) longRequest(c.req.raw, BUN_IDLE_SECONDS);
    });
}
