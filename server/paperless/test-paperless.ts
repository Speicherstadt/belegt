import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/*
 * Nachgebautes Paperless-ngx für Tests (Vitest und E2E): die Routen der REST-API, die Belegt liest, nach
 * src/paperless/urls.py und src/documents/views.py. Token-Prüfung wie TokenAuthentication („Authorization: Token …“,
 * sonst 401), Seiten wie StandardPagination ({count, next, previous, results}; eine Seite hinter dem Ende ist 404),
 * Notizen mit verschachteltem Benutzer (NotesSerializer), Prüfsumme in /metadata/ (original_checksum) und Download mit
 * original=true (sonst die Archivversion). Erfundene Daten, kein Code aus Paperless-ngx.
 */

export interface FixtureDocument {
  id: number;
  title: string;
  correspondent?: number | null;
  document_type?: number | null;
  tags?: number[];
  created?: string;
  archive_serial_number?: number | null;
  original_file_name?: string;
  notes?: { id: number; note: string; created: string; user: { id: number; username: string } | null }[];
  custom_fields?: { field: number; value: unknown }[];
  original: Uint8Array;
  /** Prüfsumme, die Paperless-ngx nennt; ohne Angabe der SHA-256 des Originals */
  checksum?: string;
}

export interface TestPaperless {
  url: string;
  token: string;
  tags: { id: number; name: string }[];
  correspondents: { id: number; name: string }[];
  document_types: { id: number; name: string }[];
  custom_fields: { id: number; name: string; data_type: string; extra_data: unknown }[];
  documents: FixtureDocument[];
  /** Pfade (Anfang), die mit 302 auf diese Adresse weiterleiten */
  redirects: Map<string, string>;
  /** Jede Anfrage: Pfad mit Abfrage, Authorization, Accept */
  requests: { pfad: string; authorization: string | undefined; accept: string | undefined }[];
  /** Vor jedem Download (Tests brechen damit ab) */
  beimDownload?: (id: number) => Promise<void> | void;
  stop(): Promise<void>;
}

function sendPage<T>(req: IncomingMessage, u: URL, items: T[], res: ServerResponse, maxPageSize = 100000) {
  const pageNumber = Number(u.searchParams.get("page") ?? 1);
  // max_page_size kürzt page_size (StandardPagination); Tests setzen eine kleine Grenze, um zu blättern
  const pageSize = Math.min(Number(u.searchParams.get("page_size") ?? 25), maxPageSize);
  const start = (pageNumber - 1) * pageSize;
  if (pageNumber < 1 || (start >= items.length && pageNumber > 1)) return json(res, 404, { detail: "Invalid page." });
  // next nimmt den Host aus der Anfrage, wie Django; Belegt baut seine Adressen trotzdem selbst
  const next = new URL(u.toString().replace(/^http:\/\/[^/]+/, `http://${req.headers.host}`));
  next.searchParams.set("page", String(pageNumber + 1));
  return json(res, 200, {
    count: items.length,
    next: start + pageSize < items.length ? next.toString() : null,
    previous: pageNumber > 1 ? "…" : null,
    all: items.map((_, i) => i),
    results: items.slice(start, start + pageSize),
  });
}

function json(res: ServerResponse, status: number, fixtures: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(fixtures));
}

type FixtureOptions = Partial<
  Pick<TestPaperless, "tags" | "correspondents" | "document_types" | "custom_fields" | "documents">
> & {
  token?: string;
  /** Notizen nur über /api/documents/:id/notes/, nicht in der Liste (ältere Versionen) */
  notizenEinzeln?: boolean;
  /** Größte Seite, die der Server liefert */
  seitenGroesse?: number;
  /** Fester Port (E2E); sonst ein freier */
  port?: number;
};

/** Die Liste der Dokumente wie DocumentSerializer, mit fields nur diese Felder */
function documentList(p: Omit<TestPaperless, "url" | "stop">, fixtures: FixtureOptions, u: URL) {
  const fields = u.searchParams.get("fields")?.split(",");
  return [...p.documents]
    .sort((a, b) => a.id - b.id)
    .map(({ original: _, checksum: __, ...d }) => {
      const fullDocument: Record<string, unknown> = {
        correspondent: null,
        document_type: null,
        tags: [],
        created: "2026-01-01",
        archive_serial_number: null,
        custom_fields: [],
        content: "Text, den Belegt nicht braucht",
        ...d,
        notes: fixtures.notizenEinzeln ? undefined : (d.notes ?? []),
      };
      return fields
        ? Object.fromEntries(Object.entries(fullDocument).filter(([k]) => fields.includes(k)))
        : fullDocument;
    });
}

/** Metadaten, Notizen oder Datei eines Dokuments */
async function sendDocumentResource(
  p: Omit<TestPaperless, "url" | "stop">,
  d: FixtureDocument,
  was: string,
  u: URL,
  res: ServerResponse,
) {
  if (was === "metadata")
    return json(res, 200, {
      original_checksum: d.checksum ?? createHash("sha256").update(d.original).digest("hex"),
      original_size: d.original.length,
      original_filename: d.original_file_name,
      has_archive_version: true,
    });
  if (was === "notes") return json(res, 200, d.notes ?? []);
  await p.beimDownload?.(d.id);
  // Ohne original=true die Archivversion (DocumentViewSet.original_requested)
  const original = u.searchParams.get("original") === "true";
  res.writeHead(200, {
    "content-type": original ? "application/octet-stream" : "application/pdf",
    "content-disposition": `attachment; filename="${d.original_file_name ?? `${d.id}.pdf`}"`,
  });
  res.end(original ? Buffer.from(d.original) : Buffer.from(`%PDF-1.7 Archivversion ${d.id}`));
}

export async function testPaperless(fixtures: FixtureOptions = {}): Promise<TestPaperless> {
  const p: Omit<TestPaperless, "url" | "stop"> = {
    token: fixtures.token ?? "paperless-test-token",
    tags: fixtures.tags ?? [],
    correspondents: fixtures.correspondents ?? [],
    document_types: fixtures.document_types ?? [],
    custom_fields: fixtures.custom_fields ?? [],
    documents: fixtures.documents ?? [],
    redirects: new Map(),
    requests: [],
  };
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://paperless.test");
    p.requests.push({ pfad: req.url ?? "", authorization: req.headers.authorization, accept: req.headers.accept });
    for (const [prefix, target] of p.redirects) {
      if (u.pathname.startsWith(prefix)) {
        res.writeHead(302, { location: target });
        return res.end();
      }
    }
    if (req.headers.authorization !== `Token ${p.token}`) return json(res, 401, { detail: "Invalid token." });
    const path = u.pathname;
    if (path === "/api/tags/") return sendPage(req, u, p.tags, res, fixtures.seitenGroesse);
    if (path === "/api/correspondents/") return sendPage(req, u, p.correspondents, res, fixtures.seitenGroesse);
    if (path === "/api/document_types/") return sendPage(req, u, p.document_types, res, fixtures.seitenGroesse);
    if (path === "/api/custom_fields/") return sendPage(req, u, p.custom_fields, res, fixtures.seitenGroesse);
    if (path === "/api/documents/") return sendPage(req, u, documentList(p, fixtures, u), res, fixtures.seitenGroesse);
    const match = /^\/api\/documents\/(\d+)\/(metadata|download|notes)\/$/.exec(path);
    if (match) {
      const d = p.documents.find((x) => x.id === Number(match[1]));
      return d
        ? sendDocumentResource(p, d, match[2]!, u, res)
        : json(res, 404, { detail: "No Document matches the given query." });
    }
    json(res, 404, { detail: "Not found." });
  });
  await new Promise<void>((fertig) => server.listen(fixtures.port ?? 0, "127.0.0.1", fertig));
  const { port } = server.address() as AddressInfo;
  return Object.assign(p, {
    url: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((fertig) => server.close(() => fertig())),
  }) as TestPaperless;
}
