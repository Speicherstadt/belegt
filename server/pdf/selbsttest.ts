import { PDFDocument } from "pdf-lib";
import { arbeitsLeser, leserSchliessen, quelleAus } from "./leser.ts";

/*
 * Prüft im gebauten Image (CI, „Container bauen und starten“), dass der Leser für PDFs arbeitet: Der Arbeitsprozess
 * startet (bun, /bin/sh, mupdf in node_modules) und rastert die Seite eines PDFs. Aufruf: bun server/pdf/selbsttest.ts
 */
const pdf = await PDFDocument.create();
pdf.addPage([200, 100]);
const quelle = quelleAus(await pdf.save());
const { pages } = await arbeitsLeser.info(quelle);
const bild = await arbeitsLeser.pageImage(quelle, 1, 100);
leserSchliessen();
if (pages !== 1 || bild.width !== 100) throw new Error("Der Leser für PDFs liefert nicht, was er soll");
console.log(`Leser für PDFs: ${pages} Seite, Bild ${bild.width} × ${bild.height} (${bild.type})`);
