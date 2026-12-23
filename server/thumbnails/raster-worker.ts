import { imageToPdf } from "./raster.ts";

/*
 * Bettet ein Bild in einem eigenen Prozess in ein PDF (siehe renderThumbnail in raster.ts): Bild auf stdin, Typ als
 * Argument, das PDF als Base64 auf stdout.
 */
const [mimeType = ""] = process.argv.slice(2);
const bytes = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
process.stdout.write(Buffer.from(await imageToPdf(bytes, mimeType)).toString("base64"));
