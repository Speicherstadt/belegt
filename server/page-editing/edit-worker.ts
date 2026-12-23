import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { editPages, isInvalidPageInput, mergePdfs, PageOperation } from "./operations.ts";

/*
 * Bearbeitet Seiten in einem eigenen Prozess (siehe runPageEditWorker): Auftrag als JSON und Ordner als Argumente, die
 * PDFs als eingabe-1.pdf, eingabe-2.pdf … im Ordner. Die neuen PDFs landen als ausgabe-1.pdf … daneben; auf stdout
 * steht {"anzahl": n} oder {"fehler": "…", "ungueltig": true|false}.
 */
const [job = "{}", directory = "", inputCount = "1"] = process.argv.slice(2);
try {
  const pdfs: Uint8Array[] = [];
  for (let i = 1; i <= Number(inputCount); i++)
    pdfs.push(new Uint8Array(await readFile(join(directory, `eingabe-${i}.pdf`))));
  const request = JSON.parse(job) as { operation: string };
  const derived =
    request.operation === "zusammenfuegen"
      ? [await mergePdfs(pdfs)]
      : await editPages(pdfs[0]!, PageOperation.parse(request));
  for (const [i, pdf] of derived.entries()) await writeFile(join(directory, `ausgabe-${i + 1}.pdf`), pdf);
  process.stdout.write(JSON.stringify({ anzahl: derived.length }));
} catch (err) {
  process.stdout.write(
    JSON.stringify(
      isInvalidPageInput(err)
        ? { fehler: err.message, ungueltig: true }
        : { fehler: "Das PDF lässt sich nicht bearbeiten", ungueltig: false },
    ),
  );
}
