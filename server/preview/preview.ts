import { eq, sql } from "drizzle-orm";
import { inhalte as contents, ansichten as previews } from "../db/schema.ts";
import { ALTE_OFFICE_TYPEN as LEGACY_OFFICE_TYPES } from "../dokumente/dateityp.ts";
import type { Umgebung as DocumentEnvironment } from "../dokumente/dokumente.ts";
import { OFFICE_TYPEN as OFFICE_TYPES } from "../dokumente/office.ts";
import { speicherbar as safeForStorage } from "../inhalt/erechnung.ts";
import { lesenImKind as readInWorker } from "../inhalt/inhalt.ts";

/*
 * Ansicht als PDF für Office-Dateien über einen Vorschau-Dienst mit der Schnittstelle von Gotenberg
 * (POST /forms/libreoffice/convert, Feld „files“, https://gotenberg.dev/docs/routes#convert-with-libreoffice).
 * LibreOffice läuft dort in einem eigenen Container, nie im Prozess von Belegt, denn es öffnet fremde Dateien.
 */

/** Typ → Endung, an der LibreOffice im Dienst das Format erkennt */
const EXTENSION: Record<string, string> = Object.fromEntries(
  Object.entries({ ...OFFICE_TYPES, ...LEGACY_OFFICE_TYPES }).map(([extension, type]) => [type, extension]),
);
export const PREVIEW_TYPES = Object.keys(EXTENSION);

/** Alte Formate liest Belegt selbst nicht; ihr Text für die Suche kommt aus der Ansicht */
const LEGACY_TYPES: string[] = Object.values(LEGACY_OFFICE_TYPES);

/** Größer wird keine Ansicht gespeichert */
export const MAX_PREVIEW_BYTES = 50 * 1024 * 1024;

export type FetchRequest = (url: string, init: RequestInit) => Promise<Response>;

/** Der Dienst ist gerade nicht da: nichts festhalten, im nächsten Lauf wieder */
const unavailable = (message: string) => Object.assign(new Error(message), { nichtErreichbar: true });
const isUnavailable = (err: unknown) => err instanceof Error && "nichtErreichbar" in err;

async function readWithLimit(res: Response): Promise<Uint8Array> {
  if (Number(res.headers.get("content-length") ?? 0) > MAX_PREVIEW_BYTES) throw new Error("Ansicht zu groß");
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of res.body ?? []) {
    length += chunk.length;
    if (length > MAX_PREVIEW_BYTES) throw new Error("Ansicht zu groß");
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export async function convertToPdf(
  bytes: Uint8Array,
  mimeType: string,
  url: string,
  { fetchRequest = fetch, timeoutMs = 120_000 }: { fetchRequest?: FetchRequest; timeoutMs?: number } = {},
): Promise<Uint8Array> {
  const extension = EXTENSION[mimeType];
  if (!extension) throw new Error(`Keine Ansicht für ${mimeType}`);
  const form = new FormData();
  form.append("files", new File([new Uint8Array(bytes)], `dokument.${extension}`));
  // Gotenberg antwortet auch 503, wenn eine Umwandlung sein Zeitlimit (--api-timeout) überschreitet. Ist der Dienst
  // dabei gesund, liegt es an der Datei; sonst stünde sie in jedem Lauf vorn und hielte alle späteren auf.
  const isHealthy = () =>
    fetchRequest(new URL("/health", url).href, { method: "GET", signal: AbortSignal.timeout(10_000) }).then(
      (r) => r.ok,
      () => false,
    );
  let res: Response;
  try {
    res = await fetchRequest(new URL("/forms/libreoffice/convert", url).href, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError" && (await isHealthy()))
      throw new Error("Nicht umwandelbar (Zeitlimit)");
    throw unavailable("Vorschau-Dienst nicht erreichbar");
  }
  // 429: Warteschlange voll, das liegt nie an der Datei
  if (res.status === 429) throw unavailable("Vorschau-Dienst ausgelastet (429)");
  if ([502, 503, 504].includes(res.status) && !(await isHealthy()))
    throw unavailable(`Vorschau-Dienst antwortet ${res.status}`);
  if (!res.ok) throw new Error(`Nicht umwandelbar (${res.status})`);
  const pdf = await readWithLimit(res);
  if (new TextDecoder().decode(pdf.subarray(0, 5)) !== "%PDF-") throw new Error("Antwort ist kein PDF");
  return pdf;
}

/**
 * Erzeugt Ansichten für Office-Dateien ohne Ansicht, die nicht gelöscht sind. Ein Fehler der Datei wird festgehalten,
 * damit sie nicht in jedem Lauf wieder scheitert; ist der Dienst nicht da, endet der Lauf ohne Eintrag.
 */
export async function generatePreviews(
  { db, speicher: storage }: DocumentEnvironment,
  url: string,
  { batchSize = 5, fetchRequest }: { batchSize?: number; fetchRequest?: FetchRequest } = {},
) {
  const types = sql`array[${sql.join(
    PREVIEW_TYPES.map((t) => sql`${t}`),
    sql`, `,
  )}]::text[]`;
  const pending = await db.execute<{ id: string; sha256: string; mime_type: string }>(sql`
    select d.id, d.sha256, d.mime_type from dokumente d
     where d.mime_type = any(${types})
       and not exists (select 1 from ansichten a where a.dokument_id = d.id)
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am limit ${batchSize}`);
  let generated = 0;
  let failed = 0;
  for (const d of pending) {
    let pdf: Uint8Array;
    try {
      // Fehlt der Speicher kurz (S3 nicht erreichbar), liegt es nicht an der Datei: Lauf beenden, nichts festhalten
      const bytes = await storage.laden(d.sha256).catch(() => {
        throw unavailable("Speicher nicht erreichbar");
      });
      pdf = await convertToPdf(new Uint8Array(bytes), d.mime_type, url, { fetchRequest });
    } catch (err) {
      if (isUnavailable(err)) return { erzeugt: generated, fehler: failed, meldung: (err as Error).message };
      const message = safeForStorage(
        (err instanceof Error ? err.message : "Nicht umwandelbar").split("\n")[0]!.slice(0, 300),
      );
      await db.insert(previews).values({ dokumentId: d.id, fehler: message }).onConflictDoNothing();
      failed++;
      continue;
    }
    // Den Text erst lesen, dann Ansicht und Text zusammen speichern: Wer auf die Ansicht wartet (die Vorschläge des
    // Sprachmodells), findet dann auch den Text
    const text = LEGACY_TYPES.includes(d.mime_type)
      ? ((await readInWorker(pdf, "application/pdf").catch(() => null))?.text ?? null)
      : null;
    await db.transaction(async (tx) => {
      await tx
        .insert(previews)
        .values({ dokumentId: d.id, pdf: Buffer.from(pdf) })
        .onConflictDoNothing();
      if (text !== null) await tx.insert(contents).values({ dokumentId: d.id, text }).onConflictDoNothing();
    });
    generated++;
  }
  return { erzeugt: generated, fehler: failed };
}

/** Die Ansicht eines Dokuments als PDF, null ohne (noch nicht erzeugt, nicht umwandelbar, kein Office) */
export async function getPreview(db: DocumentEnvironment["db"], documentId: string): Promise<Uint8Array | null> {
  const [a] = await db.select({ pdf: previews.pdf }).from(previews).where(eq(previews.dokumentId, documentId));
  return a?.pdf ? new Uint8Array(a.pdf) : null;
}

export async function hasPreview(db: DocumentEnvironment["db"], documentId: string): Promise<boolean> {
  const [a] = await db
    .select({ da: sql<boolean>`${previews.pdf} is not null` })
    .from(previews)
    .where(eq(previews.dokumentId, documentId));
  return a?.da ?? false;
}
