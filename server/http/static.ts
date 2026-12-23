import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import type { App } from "./common.ts";

/**
 * Liefert die gebaute Oberfläche (vite build, Ordner dist) aus: Dateien aus dem Ordner, sonst index.html, damit
 * Adressen wie /dokumente/… beim Neuladen die App öffnen. /api und /healthz bleiben beim Server.
 */

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

/** Einbetten in einen Frame nur durch Belegt selbst und, wenn gesetzt, die eine Seite aus BELEGT_EMBED_ORIGIN */
const staticHeaders = (embedOrigin?: string) => ({
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": `frame-ancestors 'self'${embedOrigin ? ` ${embedOrigin}` : ""}`,
  ...(embedOrigin ? {} : { "X-Frame-Options": "SAMEORIGIN" }),
});

async function readStaticFile(path: string): Promise<Uint8Array | null> {
  try {
    return (await stat(path)).isFile() ? new Uint8Array(await readFile(path)) : null;
  } catch {
    return null;
  }
}

export function staticRoutes(app: App, directory: string, embedOrigin?: string) {
  const root = normalize(directory) + sep;
  const HEADERS = staticHeaders(embedOrigin);
  // Geteilte Dateien nimmt nur der Service Worker im Browser an (src/pwa/sw.js); ohne ihn kommt hier nichts an, der
  // Server liest den Rumpf nicht und zeigt die Seite /teilen ohne Dateien
  app.post("/teilen", (c) => c.redirect("/teilen", 303));
  app.get("*", async (c, next) => {
    const path = c.req.path;
    if (path.startsWith("/api/") || path === "/healthz") return next();
    let relativePath: string;
    try {
      relativePath = decodeURIComponent(path);
    } catch {
      return next();
    }
    const target = normalize(join(root, relativePath));
    // Nichts außerhalb von dist, auch nicht mit .. oder kodierten Schrägstrichen
    const content = target.startsWith(root) ? await readStaticFile(target) : null;
    if (content)
      return c.body(new Uint8Array(content), 200, {
        ...HEADERS,
        "Content-Type": CONTENT_TYPES[extname(target)] ?? "application/octet-stream",
        // Vite versieht Dateien unter assets/ mit ihrem Hash; die ändern sich nie
        "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      });
    // Eine fehlende Datei mit Endung ist ein 404, eine Adresse der App bekommt index.html
    if (extname(relativePath)) return next();
    const index = await readStaticFile(join(root, "index.html"));
    return index
      ? c.body(new Uint8Array(index), 200, {
          ...HEADERS,
          "Content-Type": CONTENT_TYPES[".html"]!,
          "Cache-Control": "no-cache",
        })
      : next();
  });
}
