import { eq, sql } from "drizzle-orm";
import { vorschaubilder as thumbnails } from "../db/schema.ts";
import type { Umgebung as DocumentEnvironment } from "../dokumente/dokumente.ts";
import { speicherbar as safeForStorage } from "../inhalt/erechnung.ts";
import { isTransientPdfError } from "../pdf/reader.ts";
import { IMAGE_TYPES, pageCount, renderThumbnail } from "./raster.ts";

/*
 * Vorschaubilder für Liste und Kacheln, erzeugt im Worker: die erste Seite eines PDFs, ein verkleinertes JPEG oder PNG
 * und bei Office-Dateien die erste Seite ihrer Ansicht (server/preview/). Mails, Text und alles andere bekommen keins;
 * die Oberfläche zeigt dort ein Symbol. Abgeleitet wie die Ansicht, maßgeblich bleibt das Original.
 */

/** Größer wird kein Vorschaubild gespeichert; 300 px breit sind es meist 20 bis 60 KB */
export const MAX_THUMBNAIL_BYTES = 1024 * 1024;

const unavailable = (message: string) => Object.assign(new Error(message), { nichtErreichbar: true });

/**
 * Erzeugt Vorschaubilder für Dokumente ohne, die nicht gelöscht sind. Ein Fehler der Datei wird festgehalten, damit sie
 * nicht in jedem Lauf wieder scheitert; fehlt der Speicher kurz oder ist der Leser für PDFs gerade nicht zu haben, endet
 * der Lauf ohne Eintrag.
 */
export async function generateThumbnails(
  { db, speicher: storage }: DocumentEnvironment,
  { batchSize = 10, timeoutMs }: { batchSize?: number; timeoutMs?: number } = {},
) {
  const types = sql`array[${sql.join(
    ["application/pdf", ...IMAGE_TYPES].map((t) => sql`${t}`),
    sql`, `,
  )}]::text[]`;
  const pending = await db.execute<{ id: string; sha256: string; mime_type: string; ansicht: boolean }>(sql`
    select d.id, d.sha256, d.mime_type, a.pdf is not null as ansicht from dokumente d
      left join ansichten a on a.dokument_id = d.id
     where (d.mime_type = any(${types}) or a.pdf is not null)
       and not exists (select 1 from vorschaubilder v where v.dokument_id = d.id)
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am desc limit ${batchSize}`);
  let generated = 0;
  let failed = 0;
  for (const d of pending) {
    let image: Uint8Array;
    let pages: number | null = null;
    try {
      // Office: aus der Ansicht, die schon ein PDF ist; sonst aus dem Original
      const source = d.ansicht
        ? await db
            .execute<{ pdf: Buffer }>(sql`select pdf from ansichten where dokument_id = ${d.id}`)
            .then(([a]) => new Uint8Array(a!.pdf))
        : await storage.laden(d.sha256).then(
            (b) => new Uint8Array(b),
            () => {
              throw unavailable("Speicher nicht erreichbar");
            },
          );
      const type = d.ansicht ? "application/pdf" : d.mime_type;
      image = await renderThumbnail(source, type, timeoutMs);
      // Die Seitenzahl nebenbei; fehlt sie, bleibt das Bild trotzdem
      if (type === "application/pdf") pages = await pageCount(source).catch(() => null);
      if (image.byteLength > MAX_THUMBNAIL_BYTES) throw new Error("Vorschaubild zu groß");
    } catch (err) {
      if (err instanceof Error && ("nichtErreichbar" in err || isTransientPdfError(err)))
        return { erzeugt: generated, fehler: failed, meldung: err.message };
      const message = safeForStorage(
        (err instanceof Error ? err.message : "Kein Vorschaubild").split("\n")[0]!.slice(0, 300),
      );
      await db.insert(thumbnails).values({ dokumentId: d.id, fehler: message }).onConflictDoNothing();
      failed++;
      continue;
    }
    await db
      .insert(thumbnails)
      .values({ dokumentId: d.id, bild: Buffer.from(image), seiten: pages })
      .onConflictDoNothing();
    generated++;
  }
  return { erzeugt: generated, fehler: failed };
}

/** Das Vorschaubild eines Dokuments (PNG oder JPEG, siehe thumbnailMimeType), null ohne (noch nicht erzeugt, nicht möglich) */
export async function getThumbnail(db: DocumentEnvironment["db"], documentId: string): Promise<Uint8Array | null> {
  const [v] = await db.select({ bild: thumbnails.bild }).from(thumbnails).where(eq(thumbnails.dokumentId, documentId));
  return v?.bild ? new Uint8Array(v.bild) : null;
}
