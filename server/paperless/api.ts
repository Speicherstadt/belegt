import { MAX_UPLOAD } from "../runtime.ts";
import type { PaperlessField } from "./field-mapping.ts";
import type { PaperlessDocument } from "./import-document.ts";
import { parseManifestJson, readDefaultCurrency, readSelectOptions } from "./manifest.ts";

/*
 * REST-API von Paperless-ngx, nur lesend (src/paperless/urls.py, src/documents/views.py, serialisers.py). Anmeldung mit
 * „Authorization: Token …“ (rest_framework.authentication.TokenAuthentication in src/paperless/settings), die Version per
 * Accept-Kopf (AcceptHeaderVersioning, erlaubt 9 und 10). Listen kommen seitenweise ({count, results}, page und
 * page_size, StandardPagination in src/paperless/views.py). Das Token geht nur an die eingetragene Adresse: Belegt baut
 * jede Adresse selbst aus ihr (nicht aus „next“, das den Host aus der Anfrage nimmt) und folgt Weiterleitungen nur auf
 * denselben Origin.
 */

export type PaperlessFetch = (url: string, init: RequestInit) => Promise<Response>;

const PAGE_SIZE = 100;
const MAX_REDIRECTS = 5;
const MAX_JSON = 50 * 1024 * 1024;

/** Felder eines Dokuments, die Belegt braucht; ohne content, der groß sein kann (fields, DocumentViewSet) */
const DOCUMENT_FIELDS = [
  "id",
  "title",
  "correspondent",
  "document_type",
  "tags",
  "created",
  "archive_serial_number",
  "original_file_name",
  "notes",
  "custom_fields",
].join(",");

/** Fehler mit einer Meldung für die Oberfläche; nie mit Token oder Antwort des Servers */
const requestError = (message: string, status?: number) => Object.assign(new Error(message), { status });

/** Liest höchstens max Bytes aus einer Antwort, ohne mehr in den Speicher zu holen */
async function readBodyUpTo(res: Response, max: number): Promise<Uint8Array> {
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > max) throw requestError(`Datei größer als ${Math.round(max / 1024 / 1024)} MB`);
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw requestError(`Datei größer als ${Math.round(max / 1024 / 1024)} MB`);
    }
    chunks.push(value);
  }
  const b = new Uint8Array(total);
  let pos = 0;
  for (const t of chunks) {
    b.set(t, pos);
    pos += t.byteLength;
  }
  return b;
}

export interface PaperlessApi {
  /** Alle Felder, Namen von Tags, Korrespondenten und Dokumenttypen und die Zahl der Dokumente */
  catalog(): Promise<{ fields: PaperlessField[]; names: LookupNames; totalCount: number }>;
  /** Eine Seite Dokumente (ab 1), aufsteigend nach ID, ohne die schon bekannten */
  page(
    pageNumber: number,
    loadNames: LookupNames,
    bekannt: Set<number>,
  ): Promise<{ documents: PaperlessDocument[]; hasNextPage: boolean }>;
  /** Prüfsumme und Original eines Dokuments, nie die Archivversion */
  original(d: PaperlessDocument): Promise<{ checksum: string | null; bytes: Uint8Array }>;
}

export interface LookupNames {
  tags: Map<number, string>;
  correspondents: Map<number, string>;
  documentTypes: Map<number, string>;
}

/** Normalisiert die eingegebene Adresse: http(s), ohne Abfrage und ohne „/“ am Ende; sonst null */
export function normalizePaperlessUrl(input: string): string | null {
  try {
    const u = new URL(input.trim());
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, "").replace(/\/api$/, "")}`;
  } catch {
    return null;
  }
}

type Page<T> = { count?: number; results?: T[]; next?: string | null };

/** Ein Dokument, wie es die Liste liefert (DocumentSerializer mit fields) */
type RawDocument = {
  id: number;
  title?: string | null;
  correspondent?: number | null;
  document_type?: number | null;
  tags?: number[];
  created?: string | null;
  archive_serial_number?: number | null;
  original_file_name?: string | null;
  notes?: RawNote[];
  custom_fields?: { field: number; value: unknown }[];
};

/** Eine Notiz (NotesSerializer): der Benutzer verschachtelt, bei älteren Versionen nur seine ID */
type RawNote = { note: string; created?: string; user?: { username?: string } | number | null };

/** Ein Dokument aus der Liste mit Namen statt IDs */
function toImportDocument(r: RawDocument, notes: RawNote[], n: LookupNames): PaperlessDocument {
  return {
    id: r.id,
    title: r.title ?? null,
    correspondent: r.correspondent ? (n.correspondents.get(r.correspondent) ?? null) : null,
    documentType: r.document_type ? (n.documentTypes.get(r.document_type) ?? null) : null,
    tags: (r.tags ?? []).flatMap((t) => (n.tags.has(t) ? [n.tags.get(t)!] : [])),
    created: r.created ?? null,
    asn: typeof r.archive_serial_number === "number" ? r.archive_serial_number : null,
    originalFileName: r.original_file_name ?? null,
    checksum: null,
    notes: notes.map((x) => ({
      text: String(x.note ?? ""),
      author: typeof x.user === "object" && x.user ? (x.user.username ?? null) : null,
      created: x.created ?? null,
    })),
    fields: (r.custom_fields ?? []).map((c) => ({ fieldId: c.field, value: c.value })),
  };
}

/** HTTP zur eingetragenen Adresse: mit Token und Version, Weiterleitungen nur auf denselben Origin */
function createRequester({ url, token, fetchRequest }: { url: string; token: string; fetchRequest: PaperlessFetch }) {
  const origin = new URL(url).origin;

  async function request(path: string, timeoutMs = 30_000): Promise<Response> {
    let target = `${url}${path}`;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const res = await fetchRequest(target, {
        headers: { authorization: `Token ${token}`, accept: "application/json; version=9" },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      }).catch((err: Error) => {
        throw requestError(
          `Paperless-ngx nicht erreichbar (${err.name === "TimeoutError" ? "Zeitüberschreitung" : err.message})`,
        );
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const location = res.headers.get("location");
        const next = location ? new URL(location, target) : null;
        // Das Token darf nur an die eingetragene Adresse gehen, nie an einen anderen Host
        if (!next || next.origin !== origin)
          throw requestError(`Weiterleitung auf einen anderen Host abgelehnt (${next?.host ?? "ohne Ziel"})`);
        target = next.toString();
        continue;
      }
      if (!res.ok) await res.body?.cancel();
      if (res.status === 401 || res.status === 403)
        throw requestError(`Paperless-ngx lehnt das Token ab (${res.status})`);
      if (!res.ok) throw requestError(`Paperless-ngx antwortet ${res.status} auf ${path.split("?")[0]}`, res.status);
      return res;
    }
    throw requestError("Zu viele Weiterleitungen");
  }

  async function json<T>(path: string): Promise<T> {
    const res = await request(path);
    try {
      return parseManifestJson(new TextDecoder().decode(await readBodyUpTo(res, MAX_JSON))) as T;
    } catch {
      throw requestError(`Paperless-ngx: keine gültige Antwort auf ${path.split("?")[0]}`);
    }
  }

  /** Alle Seiten einer Liste; „next“ sagt nur, ob es weitergeht, die Adresse baut Belegt selbst */
  async function requestAllPages<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    for (let n = 1; ; n++) {
      const s = await json<Page<T>>(`${path}?page=${n}&page_size=${PAGE_SIZE}`);
      items.push(...(s.results ?? []));
      if (!s.next || !s.results?.length || n > 10_000) return items;
    }
  }

  return { request, json, requestAllPages };
}

export function paperlessApi({
  url,
  token,
  fetchRequest = (u, init) => fetch(u, init),
}: {
  url: string;
  token: string;
  fetchRequest?: PaperlessFetch;
}): PaperlessApi {
  const { request, json, requestAllPages } = createRequester({ url, token, fetchRequest });
  const loadNames = async (path: string) =>
    new Map((await requestAllPages<{ id: number; name: string }>(path)).map((x) => [x.id, String(x.name)]));

  return {
    async catalog() {
      const [tags, correspondents, documentTypes, rawFields, firstPage] = await Promise.all([
        loadNames("/api/tags/"),
        loadNames("/api/correspondents/"),
        loadNames("/api/document_types/"),
        requestAllPages<{ id: number; name: string; data_type: string; extra_data: unknown }>("/api/custom_fields/"),
        json<Page<unknown>>("/api/documents/?page=1&page_size=1&fields=id"),
      ]);
      const fields = rawFields.map((f) => ({
        id: f.id,
        name: String(f.name),
        type: String(f.data_type),
        options: readSelectOptions(f.extra_data),
        currency: readDefaultCurrency(f.extra_data),
      }));
      return { fields, names: { tags, correspondents, documentTypes }, totalCount: Number(firstPage.count ?? 0) };
    },

    async page(pageNumber, n, bekannt) {
      const s = await json<Page<RawDocument>>(
        `/api/documents/?page=${pageNumber}&page_size=${PAGE_SIZE}&ordering=id&fields=${DOCUMENT_FIELDS}`,
      ).catch((err: { status?: number }): Page<RawDocument> => {
        // Hinter dem Ende: Seit der vorigen Seite sind Dokumente weggefallen
        if (pageNumber > 1 && err.status === 404) return {};
        throw err;
      });
      const items = s.results ?? [];
      const documents = await Promise.all(
        items
          .filter((r) => !bekannt.has(r.id))
          .map(async (r) => {
            // Ohne notes in der Liste (ältere Versionen) die eigene Route der Notizen
            const notes = Array.isArray(r.notes) ? r.notes : await json<unknown>(`/api/documents/${r.id}/notes/`);
            return toImportDocument(r, Array.isArray(notes) ? notes : [], n);
          }),
      );
      return { documents, hasNextPage: Boolean(s.next) && items.length > 0 };
    },

    async original(d) {
      // original_checksum aus metadata und die Datei mit original=true beziehen sich auf dieselbe (neueste) Version
      // (DocumentViewSet.metadata, file_response mit original_requested)
      const meta = await json<{ original_checksum?: string | null }>(`/api/documents/${d.id}/metadata/`);
      const res = await request(`/api/documents/${d.id}/download/?original=true`, 120_000);
      return { checksum: meta.original_checksum ?? null, bytes: await readBodyUpTo(res, MAX_UPLOAD) };
    },
  };
}
