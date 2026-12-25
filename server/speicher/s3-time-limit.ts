import { unavailable } from "../unavailable.ts";

/** Kurze Anfragen: Nachsehen (HEAD), Auflisten und Löschen. Inhalte dürfen länger dauern, sie können groß sein */
const isShort = (url: string, method: string) =>
  method === "HEAD" || method === "DELETE" || (method === "GET" && new URL(url).search !== "");

/**
 * Bricht eine kurze Anfrage an S3 nach der Zeit ab, auch mitten in der Antwort: Sie läuft teils in einer Transaktion, und
 * ein hängender Speicher soll deren Verbindung nicht minutenlang belegen.
 */
export function shortRequestLimit(url: string, method: string, ms = 30_000): { signal?: AbortSignal } {
  if (!isShort(url, method)) return {};
  const controller = new AbortController();
  setTimeout(() => controller.abort(unavailable("Speicher nicht erreichbar")), ms).unref();
  return { signal: controller.signal };
}
