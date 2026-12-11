import { DPI } from "../pdf/leser.ts";
import { archivPdf, fassungAusBildern } from "./erzeugen.ts";

/*
 * Archivfassung in einem eigenen Prozess (siehe archivfassungImKind). Ein Bild kommt auf stdin, mit Typ und Zeitlimit
 * als Argumenten. Die Seiten eines PDFs hat der Leser für PDFs schon gerastert: Dann ist der Typ „bilder“, und es
 * folgen der Ordner und die Namen der Bilder darin. Auf stdout stehen Seitenzahl und PDF (Base64) als JSON, oder die
 * Meldung, warum es keine Fassung gibt.
 */
const [mimeType = "", zeitlimit = "", ordner = "", ...bilder] = process.argv.slice(2);
const limit = Number(zeitlimit) || undefined;
const fassung =
  mimeType === "bilder"
    ? fassungAusBildern(ordner, bilder, { zeitlimit: limit, dpi: DPI })
    : archivPdf(new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer()), mimeType, limit);
const ergebnis = await fassung.then(
  ({ pdf, seiten }) => ({ seiten, pdf: Buffer.from(pdf).toString("base64") }),
  (err: unknown) => ({ fehler: err instanceof Error ? err.message : "Keine Archivfassung" }),
);
process.stdout.write(JSON.stringify(ergebnis));
