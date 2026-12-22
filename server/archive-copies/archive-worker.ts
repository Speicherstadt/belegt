import { DPI } from "../pdf/leser.ts";
import { createArchiveCopyFromImages } from "./create-archive-copy.ts";

/*
 * Archivfassung in einem eigenen Prozess (siehe createArchiveCopyInWorker). Die Bilder legt der Worker vorher in einen Ordner,
 * den er auch wegräumt: Argumente sind die Art („seiten“ für die Seiten eines PDFs, die der Leser mit DPI gerastert hat,
 * „bild“ für ein Bild mit eigener Auflösung), das Zeitlimit, der Ordner und die Namen der Bilder darin. Auf stdout stehen
 * Seitenzahl und PDF (Base64) als JSON, oder die Meldung, warum es keine Fassung gibt.
 */
const [mode = "", timeoutMs = "", directory = "", ...images] = process.argv.slice(2);
const result = await createArchiveCopyFromImages(directory, images, {
  timeoutMs: Number(timeoutMs) || undefined,
  dpi: mode === "seiten" ? DPI : undefined,
}).then(
  ({ pdf, seiten }) => ({ seiten, pdf: Buffer.from(pdf).toString("base64") }),
  (err: unknown) => ({ fehler: err instanceof Error ? err.message : "Keine Archivfassung" }),
);
process.stdout.write(JSON.stringify(result));
