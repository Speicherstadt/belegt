import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pdfTeilen, teilbereiche, trennerInBildern } from "./trennen.ts";

/*
 * Teilt einen Stapel in einem eigenen Prozess (siehe teilenImKind): PDF auf stdin; Code, Ordner und die Namen der
 * Seitenbilder darin als Argumente (die hat der Leser für PDFs schon gerastert). Die Teile landen als teil-1.pdf,
 * teil-2.pdf … im Ordner, auf stdout steht {"teile": Anzahl}, 0 ohne Trennblatt.
 */
const [code = "", ordner = "", ...bilder] = process.argv.slice(2);
const pdf = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
const bereiche = teilbereiche(bilder.length, await trennerInBildern(ordner, bilder, code));
const teile = bereiche ? await pdfTeilen(pdf, bereiche) : [];
for (const [i, teil] of teile.entries()) await writeFile(join(ordner, `teil-${i + 1}.pdf`), teil);
process.stdout.write(JSON.stringify({ teile: teile.length }));
