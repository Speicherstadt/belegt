import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findSeparatorPages, partitionPages, splitPdf } from "./split.ts";

/*
 * Teilt einen Stapel in einem eigenen Prozess (siehe splitStackInWorker): PDF auf stdin; Code, Ordner und die Namen der
 * Seitenbilder darin als Argumente (die hat der Leser für PDFs schon gerastert). Die Teile landen als teil-1.pdf,
 * teil-2.pdf … im Ordner, auf stdout steht {"teile": Anzahl}, 0 ohne Trennblatt.
 */
const [code = "", directory = "", ...images] = process.argv.slice(2);
const pdf = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
const groups = partitionPages(images.length, await findSeparatorPages(directory, images, code));
const parts = groups ? await splitPdf(pdf, groups) : [];
for (const [i, part] of parts.entries()) await writeFile(join(directory, `teil-${i + 1}.pdf`), part);
process.stdout.write(JSON.stringify({ teile: parts.length }));
