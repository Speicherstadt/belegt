import { degrees, PDFDocument } from "pdf-lib";
import { z } from "zod";

/*
 * Seiten eines PDFs bearbeiten, ohne das Original anzufassen: Jede Operation baut mit pdf-lib ein neues PDF aus Kopien
 * der Seiten (copyPages), das Belegt als eigenes Dokument aufnimmt (server/page-editing/derivations.ts). Ohne neue Metadaten,
 * damit dieselbe Operation dieselben Bytes ergibt.
 */

/** Höchstens so viele Seiten nennt eine Operation */
const MAX_OPERATION_PAGES = 5000;
const PageNumber = z.number().int().min(1).max(MAX_OPERATION_PAGES);

export const PageOperation = z.discriminatedUnion("operation", [
  /** Drehung im Uhrzeigersinn, zur vorhandenen Drehung der Seite dazu */
  z.object({
    operation: z.literal("drehen"),
    drehungen: z
      .array(z.object({ seite: PageNumber, grad: z.union([z.literal(90), z.literal(180), z.literal(270)]) }))
      .min(1)
      .max(MAX_OPERATION_PAGES),
  }),
  z.object({ operation: z.literal("entfernen"), seiten: z.array(PageNumber).min(1).max(MAX_OPERATION_PAGES) }),
  /** Zwei Teile: Seiten 1 bis nach und der Rest */
  z.object({ operation: z.literal("teilen"), nach: PageNumber }),
]);
export type PageOperation = z.infer<typeof PageOperation>;
export type DerivationOperation = PageOperation["operation"] | "zusammenfuegen";

/** Fehler an der Eingabe (Seite gibt es nicht, nichts bliebe übrig), nicht am PDF */
const invalidPageInput = (message: string) => Object.assign(new Error(message), { invalidInput: true });
export const isInvalidPageInput = (err: unknown): err is Error => err instanceof Error && "invalidInput" in err;

const loadPdf = (pdf: Uint8Array) => PDFDocument.load(pdf, { updateMetadata: false });

/** Ein neues PDF aus den Seiten (ab 0) der Quelle, in dieser Reihenfolge; rotations je Seite in Grad dazu */
async function copySelectedPages(source: PDFDocument, pages: number[], rotations: Map<number, number> = new Map()) {
  const output = await PDFDocument.create({ updateMetadata: false });
  const copies = await output.copyPages(source, pages);
  copies.forEach((copy, i) => {
    const angle = rotations.get(pages[i]!) ?? 0;
    if (angle) copy.setRotation(degrees((((copy.getRotation().angle + angle) % 360) + 360) % 360));
    output.addPage(copy);
  });
  return output.save();
}

function checkPageNumbers(pages: number[], pageCount: number) {
  const outOfRange = pages.find((s) => s > pageCount);
  if (outOfRange) throw invalidPageInput(`Seite ${outOfRange} gibt es nicht, das PDF hat ${pageCount}`);
}

/** Wendet eine Operation auf ein PDF an: ein neues PDF, beim Teilen zwei */
export async function editPages(pdf: Uint8Array, op: PageOperation): Promise<Uint8Array[]> {
  const source = await loadPdf(pdf);
  const pageCount = source.getPageCount();
  const allPages = source.getPageIndices();
  switch (op.operation) {
    case "drehen": {
      checkPageNumbers(
        op.drehungen.map((d) => d.seite),
        pageCount,
      );
      const rotations = new Map<number, number>();
      for (const d of op.drehungen) rotations.set(d.seite - 1, ((rotations.get(d.seite - 1) ?? 0) + d.grad) % 360);
      if ([...rotations.values()].every((g) => g === 0)) throw invalidPageInput("Keine Seite ist gedreht");
      return [await copySelectedPages(source, allPages, rotations)];
    }
    case "entfernen": {
      checkPageNumbers(op.seiten, pageCount);
      const removed = new Set(op.seiten.map((s) => s - 1));
      const remaining = allPages.filter((s) => !removed.has(s));
      if (!remaining.length) throw invalidPageInput("Es bliebe keine Seite übrig");
      return [await copySelectedPages(source, remaining)];
    }
    case "teilen": {
      if (op.nach >= pageCount)
        throw invalidPageInput(
          `Nach Seite ${op.nach} lässt sich ein PDF mit ${pageCount === 1 ? "einer Seite" : `${pageCount} Seiten`} nicht teilen`,
        );
      return [
        await copySelectedPages(source, allPages.slice(0, op.nach)),
        await copySelectedPages(source, allPages.slice(op.nach)),
      ];
    }
  }
}

/** Fügt PDFs in dieser Reihenfolge zu einem neuen zusammen */
export async function mergePdfs(pdfs: Uint8Array[]): Promise<Uint8Array> {
  if (pdfs.length < 2) throw invalidPageInput("Mindestens zwei PDFs");
  const output = await PDFDocument.create({ updateMetadata: false });
  for (const pdf of pdfs) {
    const source = await loadPdf(pdf);
    for (const page of await output.copyPages(source, source.getPageIndices())) output.addPage(page);
  }
  return output.save();
}

/** Name des neuen Dokuments aus dem der Quelle */
export function derivedFilename(filename: string | null, operation: DerivationOperation, part?: number): string {
  const stem = (filename ?? "dokument").replace(/\.pdf$/i, "") || "dokument";
  if (operation === "teilen") return `${stem}-${part ?? 1}.pdf`;
  const suffix = { drehen: "gedreht", entfernen: "Seiten entfernt", zusammenfuegen: "zusammengefügt" }[operation];
  return `${stem} (${suffix}).pdf`;
}
