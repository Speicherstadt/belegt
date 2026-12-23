import { PDFDocument } from "pdf-lib";
import { backgroundReader, closeReaders, sourceFromBytes } from "./reader.ts";

/*
 * Prüft im gebauten Image (CI, „Container bauen und starten“), dass der Leser für PDFs arbeitet: Der Arbeitsprozess
 * startet (bun, /bin/sh, mupdf in node_modules) und rastert die Seite eines PDFs. Aufruf: bun server/pdf/self-test.ts
 */
const pdf = await PDFDocument.create();
pdf.addPage([200, 100]);
const source = sourceFromBytes(await pdf.save());
const { pages } = await backgroundReader.info(source);
const image = await backgroundReader.pageImage(source, 1, 100);
closeReaders();
if (pages !== 1 || image.width !== 100) throw new Error("Der Leser für PDFs liefert nicht, was er soll");
console.log(`Leser für PDFs: ${pages} Seite, Bild ${image.width} × ${image.height} (${image.type})`);
