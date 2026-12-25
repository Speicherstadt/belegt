/* OpenAPI für Mails: aufnehmen, ansehen und ihre Zustellungen aus dem SMTP-Journal (docs/eingang.md) */

const uuid = { type: "string", format: "uuid" } as const;
const idParam = { name: "id", in: "path", required: true, schema: uuid } as const;
const json = (schema: object) => ({ "application/json": { schema } });
const fehler = {
  description: "Fehler",
  content: json({ type: "object", properties: { fehler: { type: "string" } } }),
};

export const mailPaths = {
  "/api/dokumente/{id}/mail": {
    get: {
      summary: "Mail zum Dokument; kopie (Cc) ist null, wenn die Mail vor dieser Angabe archiviert wurde",
      parameters: [idParam],
      responses: { "200": { description: "Mail" }, "404": fehler },
    },
  },
  "/api/dokumente/{id}/enthaltene-mail": {
    get: {
      summary: "Die Mail aus einem Journalbericht von Exchange, unverändert; den Bericht selbst bekommt kein API-Token",
      parameters: [idParam],
      responses: {
        "200": {
          description: "Mail",
          content: { "message/rfc822": { schema: { type: "string", format: "binary" } } },
        },
        "403": fehler,
        "404": fehler,
        "409": fehler,
        "410": fehler,
      },
    },
  },
  "/api/dokumente/{id}/zustellungen": {
    get: {
      summary:
        "Zustellungen einer Mail über das SMTP-Journal mit den Empfängern des Umschlags, auch BCC (nur Inhaber, Steuerberatung und Prüfer mit Sitzung, kein API-Token)",
      parameters: [idParam],
      responses: {
        "200": {
          description: "Zustellungen, älteste zuerst; leer für Mails von anderen Quellen",
          content: json({
            type: "array",
            items: {
              type: "object",
              properties: {
                id: uuid,
                dokumentId: uuid,
                umschlagVon: { type: "string", description: "leer beim leeren Absender <>" },
                umschlagAn: { type: "array", items: { type: "string" } },
                herkunft: { type: "string", enum: ["umschlag", "journalbericht", "unlesbarer_bericht"] },
                zugestelltAm: { type: "string", format: "date-time" },
              },
            },
          }),
        },
        "403": fehler,
        "404": fehler,
      },
    },
  },
  "/api/mails": {
    post: {
      summary: "Mails aufnehmen, .eml oder MBOX (Recht schreiben)",
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              required: ["datei"],
              properties: { datei: { type: "string", format: "binary" } },
            },
          },
        },
      },
      responses: {
        "201": {
          description: "Neu und doppelt (Dokument-IDs)",
          content: json({
            type: "object",
            properties: {
              neu: { type: "array", items: uuid },
              doppelt: { type: "array", items: uuid },
              anhaengeVorhanden: {
                type: "integer",
                description: "Anhänge neuer Mails, die schon als Dokument im Archiv lagen; die Mail verweist darauf",
              },
              pst: { ...uuid, description: "Bei einer Outlook-Datei das Dokument der Datei selbst" },
              nichtGelesen: {
                type: "integer",
                description:
                  "Mails oder Ordner einer Outlook-Datei, die sich nicht lesen ließen; fehlt, wenn alles gelesen ist",
              },
              unvollstaendig: {
                type: "boolean",
                description:
                  "true, wenn das Lesen der Outlook-Datei vorher abbrach: Die Mails bis dahin sind archiviert, wie viele fehlen, ist nicht bekannt; fehlt sonst",
              },
            },
          }),
        },
      },
    },
  },
} as const;
