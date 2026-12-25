import type { App, AppUmgebung } from "./gemeinsam.ts";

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
  ["POST", "/api/quellen/:id/abrufen"],
  ["GET", "/api/quellen/:id/ordner"],
  ["POST", "/api/firmenzugang/abgleichen"],
] as const;

/** Meldet die langen Anfragen an longRequest; nach zugangPruefen, damit nur Angemeldete eine Verbindung offen halten */
export function longRequestMiddleware(app: App, { longRequest }: AppUmgebung) {
  if (!longRequest) return;
  for (const [method, path] of LONG_REQUESTS)
    app.on(method, path, (c, next) => {
      if (!c.req.raw.body) longRequest(c.req.raw);
      return next();
    });
}
