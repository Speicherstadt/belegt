import { makeZip } from "client-zip";
import { sql } from "drizzle-orm";
import { documentVisibilityFor, visibleDocumentCondition } from "../access/document-visibility.ts";
import type { AuthenticatedUser } from "../auth.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import { originalWithheld, WITHHELD } from "../mail/original-access.ts";

/*
 * Mehrere Dokumente als ZIP (docs/dokument.md): die Originale unverändert, unter lesbaren Namen. Nur was der Zugang
 * sieht (server/access/document-visibility.ts); Unsichtbares fehlt ohne Hinweis, als gäbe es es nicht. Das ZIP entsteht als Stream:
 * Jedes Original wird erst gelesen, wenn das ZIP bei ihm ankommt, sodass höchstens eine Datei im Speicher liegt.
 */

/** So viele Dokumente höchstens, so viele wie eine Seite der Liste */
export const ZIP_MAX_DOCUMENTS = 200;
/** So viele Bytes höchstens, Summe der Originale; danach lieber den Z3-Export oder mehrere ZIPs */
export const ZIP_MAX_BYTES = 2 * 1024 ** 3;

/** Endung je Typ, wenn der Dateiname keine hat */
const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/tiff": ".tif",
  "application/xml": ".xml",
  "text/xml": ".xml",
  "message/rfc822": ".eml",
  "application/mbox": ".mbox",
  "application/vnd.ms-outlook-pst": ".pst",
  "text/plain": ".txt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/msword": ".doc",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/rtf": ".rtf",
};

/**
 * Ein Teil eines Namens ohne Zeichen, die in Windows, macOS oder Linux nicht erlaubt sind oder aus dem Ordner führen
 * (/ \ : * ? " < > | und Steuerzeichen), ohne unsichtbare Zeichen für Breite und Schreibrichtung (mit U+202E sähe
 * „Rechnung‮fdp.exe“ aus wie „Rechnungexe.pdf“), ohne Punkte und Leerzeichen am Rand und höchstens 100 Zeichen lang,
 * gezählt in ganzen Zeichen, damit kein halbes Emoji übrig bleibt
 */
export function sanitizeNamePart(text: string): string {
  const sanitized = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: gerade die Steuerzeichen sollen weg
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ");
  return Array.from(sanitized)
    .slice(0, 100)
    .join("")
    .replace(/^[\s.]+|[\s.]+$/g, "");
}

export interface ZipDocumentName {
  asn: number;
  /** Tag des Dokuments (Entstehung, sonst Eingang), JJJJ-MM-TT */
  date: string;
  title: string | null;
  fileName: string | null;
  mimeType: string;
}

/** „ASN0042-2026-03-14-Rechnung Telekom.pdf“: Archivnummer, Tag, Titel (sonst Dateiname), Endung des Originals */
export function zipDocumentName(d: ZipDocumentName): string {
  const extension =
    /\.[a-z0-9]{1,8}$/i.exec(d.fileName ?? "")?.[0]?.toLowerCase() ?? EXTENSION_BY_MIME_TYPE[d.mimeType] ?? "";
  const baseName = (d.fileName ?? "").replace(/\.[^.]*$/, "");
  const title = sanitizeNamePart(d.title ?? "") || sanitizeNamePart(baseName);
  return [`ASN${String(d.asn).padStart(4, "0")}`, d.date, ...(title ? [title] : [])].join("-") + extension;
}

/** Gleiche Namen (ohne Rücksicht auf Groß- und Kleinschreibung) bekommen „ (2)“, „ (3)“ … vor der Endung */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const [, stem, extension] = /^(.*?)(\.[^.]*)?$/.exec(name) ?? [];
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${extension ?? ""}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

type ExportRow = {
  id: string;
  sha256: string;
  groesse: string;
  mime_type: string;
  dateiname: string | null;
  eingegangen_am: Date;
  asn: string;
  tag: string;
  titel: string | null;
  geloescht: boolean;
};

export type ZipResult =
  { ok: true; stream: ReadableStream<Uint8Array>; count: number } | { ok: false; reason: "none" | "tooLarge" };

/**
 * Das ZIP zu den IDs in ihrer Reihenfolge. Gelöschte und Originale, die fehlen oder nicht mehr zu ihrem Hash passen,
 * stehen statt der Datei in „nicht-enthalten.txt“, damit niemand ein unvollständiges ZIP für vollständig hält.
 */
export async function exportSelectedDocuments(
  environment: DocumentEnvironment,
  ids: string[],
  /** Wer das ZIP bekommt; ohne: alles, für Aufrufe aus dem Code */
  reader?: AuthenticatedUser,
  {
    maxBytes = ZIP_MAX_BYTES,
    onDocument,
  }: {
    maxBytes?: number;
    /** Bekommt jedes Dokument, bevor es ins ZIP geht; scheitert das, bricht das ZIP ab */
    onDocument?: (ids: string[]) => Promise<void>;
  } = {},
): Promise<ZipResult> {
  const visibility = reader && documentVisibilityFor(reader);
  // Postgres liefert UUIDs klein geschrieben; so findet die Reihenfolge jede Zeile wieder
  const uniqueIds = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return { ok: false, reason: "none" };
  const rows = [
    ...(await environment.db.execute<ExportRow>(sql`
      select d.id, d.sha256, d.groesse, d.mime_type, d.dateiname, d.eingegangen_am, a.nummer as asn,
             belegt_dokument_tag(d.id)::text as tag, e.titel,
             exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null) as geloescht
        from dokumente d
        join archivnummern a on a.dokument_id = d.id
        left join lateral (select titel from einordnungen x where x.dokument_id = d.id
                            order by x.erstellt_am desc, x.id desc limit 1) e on true
       where d.id = any(${sql`array[${sql.join(
         uniqueIds.map((id) => sql`${id}`),
         sql`, `,
       )}]::uuid[]`})
         and ${visibleDocumentCondition("d.id", visibility)}`)),
  ];
  if (!rows.length) return { ok: false, reason: "none" };
  const positions = new Map(uniqueIds.map((id, i) => [id, i]));
  rows.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
  const available = rows.filter((z) => !z.geloescht);
  if (available.reduce((total, z) => total + Number(z.groesse), 0) > maxBytes) return { ok: false, reason: "tooLarge" };
  const names = uniqueNames(
    rows.map((z) =>
      zipDocumentName({
        asn: Number(z.asn),
        date: z.tag,
        title: z.titel,
        fileName: z.dateiname,
        mimeType: z.mime_type,
      }),
    ),
  );

  async function* entries() {
    const missing: string[] = [];
    for (const [i, z] of rows.entries()) {
      const name = names[i]!;
      if (z.geloescht) {
        missing.push(`${name}: gelöscht`);
        continue;
      }
      // laden prüft den Hash; was nicht passt, geht nicht als Original hinaus
      const bytes = await environment.speicher.laden(z.sha256).catch(() => null);
      if (!bytes) {
        missing.push(`${name}: Datei fehlt oder wurde verändert`);
        continue;
      }
      const document = { id: z.id, mimeType: z.mime_type, dateiname: z.dateiname };
      const withheld =
        reader && (await originalWithheld(environment.db, document, reader, async () => new Uint8Array(bytes)));
      if (withheld) {
        missing.push(`${name}: ${WITHHELD[withheld]}`);
        continue;
      }
      await onDocument?.([z.id]);
      yield { name, input: new Uint8Array(bytes), lastModified: new Date(z.eingegangen_am) };
    }
    if (missing.length)
      yield { name: "nicht-enthalten.txt", input: `${missing.join("\n")}\n`, lastModified: new Date() };
  }
  return { ok: true, stream: makeZip(entries(), { buffersAreUTF8: true }), count: available.length };
}
