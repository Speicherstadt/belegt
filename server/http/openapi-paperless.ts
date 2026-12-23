import { RETENTION_KINDS } from "../../shared/retention.ts";

/*
 * OpenAPI für den Umzug aus Paperless-ngx (docs/umzug.md): nur der Inhaber mit Sitzung, kein API-Token.
 */

const uuid = { type: "string", format: "uuid" } as const;
const json = (schema: object) => ({ "application/json": { schema } });
const errorResponse = {
  description: "Fehler",
  content: json({ type: "object", properties: { fehler: { type: "string" } } }),
};
const idParam = { name: "id", in: "path", required: true, schema: uuid } as const;
const ownerOnly = "Nur der Inhaber mit Sitzung";

const run = {
  type: "object",
  properties: {
    id: uuid,
    art: { type: "string", enum: ["api", "export"] },
    status: { type: "string", enum: ["wartet", "laeuft", "fertig", "abgebrochen", "fehler"] },
    gesamt: { type: ["integer", "null"] },
    uebernommen: {
      type: "integer",
      description: "Übernommen, auch schon vorhandene und aus früheren Läufen der Quelle",
    },
    doppelt: { type: "integer" },
    fehler: { type: "integer" },
    meldung: { type: ["string", "null"] },
    hinweise: { type: "array", items: { type: "string" } },
  },
} as const;

export const paperlessPaths = {
  "/api/paperless/quellen": {
    get: {
      summary: `${ownerOnly}: Instanzen von Paperless-ngx (ohne Token)`,
      responses: { "200": { description: "Liste" }, "403": errorResponse },
    },
    post: {
      summary: `${ownerOnly}: Instanz verbinden; das Token liegt danach nur verschlüsselt in der Datenbank`,
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["name", "url", "token"],
          properties: { name: { type: "string" }, url: { type: "string", format: "uri" }, token: { type: "string" } },
        }),
      },
      responses: {
        "201": { description: "Quelle ohne Token" },
        "400": errorResponse,
        "403": errorResponse,
        "503": errorResponse,
      },
    },
  },
  "/api/paperless/quellen/{id}/starten": {
    post: {
      summary: `${ownerOnly}: Import über die API starten; überspringt, was frühere Läufe der Quelle übernommen haben`,
      parameters: [idParam],
      responses: { "201": { description: "Lauf", content: json(run) }, "404": errorResponse, "409": errorResponse },
    },
  },
  "/api/paperless/export": {
    post: {
      summary: `${ownerOnly}: ZIP aus document_exporter --zip hochladen (Körper ist die Datei, Name in ?name=); der Worker importiert`,
      parameters: [{ name: "name", in: "query", schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/zip": { schema: { type: "string", format: "binary" } } } },
      responses: {
        "201": { description: "Lauf", content: json(run) },
        "400": errorResponse,
        "413": errorResponse,
        "503": errorResponse,
      },
    },
  },
  "/api/paperless/importe": {
    get: {
      summary: `${ownerOnly}: Läufe, neueste zuerst, mit Stand`,
      responses: {
        "200": { description: "Läufe", content: json({ type: "array", items: run }) },
        "403": errorResponse,
      },
    },
  },
  "/api/paperless/importe/{id}/fehler": {
    get: {
      summary: `${ownerOnly}: Fehler eines Laufs mit Paperless-ID, Titel und Grund`,
      parameters: [idParam],
      responses: { "200": { description: "Fehler" }, "403": errorResponse },
    },
  },
  "/api/paperless/importe/{id}/abbrechen": {
    post: {
      summary: `${ownerOnly}: Lauf abbrechen; ein laufender hört nach dem aktuellen Dokument auf`,
      parameters: [idParam],
      responses: { "200": { description: "ok" }, "404": errorResponse },
    },
  },
  "/api/paperless/zuordnungen": {
    get: {
      summary: `${ownerOnly}: Zuordnungen Dokumenttyp oder Tag → Art`,
      responses: { "200": { description: "Liste" } },
    },
    post: {
      summary: `${ownerOnly}: Zuordnung anlegen; passende Dokumente ordnet der Import gleich ein`,
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["art", "name", "zielArt"],
          properties: {
            art: { type: "string", enum: ["dokumenttyp", "tag"] },
            name: { type: "string" },
            zielArt: { type: "string", enum: RETENTION_KINDS.filter((k) => k !== "freiwillig") },
          },
        }),
      },
      responses: { "201": { description: "Zuordnung" }, "400": errorResponse, "409": errorResponse },
    },
  },
  "/api/paperless/zuordnungen/{id}": {
    delete: {
      summary: `${ownerOnly}: Zuordnung entfernen`,
      parameters: [idParam],
      responses: { "200": { description: "ok" }, "404": errorResponse },
    },
  },
} as const;
