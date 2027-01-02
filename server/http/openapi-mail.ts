/* OpenAPI für Mails: aufnehmen, ansehen, zurücklegen und ihre Zustellungen aus dem SMTP-Journal (docs/smtp-journal.md) */

const uuid = { type: "string", format: "uuid" } as const;
const idParam = { name: "id", in: "path", required: true, schema: uuid } as const;
const json = (schema: object) => ({ "application/json": { schema } });
const fehler = {
  description: "Fehler",
  content: json({ type: "object", properties: { fehler: { type: "string" } } }),
};
const mailReturn = {
  type: "object",
  properties: {
    ergebnis: { type: "string", enum: ["abgelegt", "vorhanden"] },
    postfach: { type: "string" },
    ordner: { type: "string" },
    unveraendert: {
      type: ["boolean", "null"],
      description: "false: Der Mailserver hat die Mail beim Ablegen umgeschrieben; null: nicht prüfbar",
    },
  },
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
  "/api/dokumente/{id}/zuruecklegen": {
    post: {
      summary:
        "Archivierte Mail unverändert in ein eingerichtetes Postfach zurücklegen, ohne Versand (nur Inhaber mit Sitzung, kein API-Token)",
      parameters: [idParam],
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["quelleId"],
          properties: {
            quelleId: uuid,
            ordner: {
              type: ["string", "null"],
              description: "id aus /api/quellen/{id}/ordner; ohne Angabe „Aus dem Archiv“, bei Bedarf angelegt",
            },
            blindkopienBestaetigt: {
              type: "boolean",
              default: false,
              description:
                "Nötig, wenn das Original Blindkopien (BCC) nennt oder sich nicht sicher lesen lässt; sonst 409 mit grund blindkopien",
            },
          },
        }),
      },
      responses: {
        "200": { description: "Die Mail lag schon im Ordner, es kam keine zweite dazu", content: json(mailReturn) },
        "201": { description: "Abgelegt", content: json(mailReturn) },
        "400": fehler,
        "403": fehler,
        "404": fehler,
        "409": fehler,
        "410": fehler,
        "502": fehler,
        "503": fehler,
      },
    },
  },
  "/api/mails/vorhanden": {
    post: {
      summary: "Welche Mails schon im Archiv liegen, nach Message-ID (Recht lesen)",
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["messageIds"],
          properties: {
            messageIds: {
              type: "array",
              minItems: 1,
              maxItems: 500,
              items: { type: "string", example: "<abc@example.org>" },
              description: "Mit spitzen Klammern wie im Kopf der Mail oder ohne wie bei JMAP (RFC 8621)",
            },
          },
        }),
      },
      responses: {
        "200": {
          description:
            "Nur die Treffer; was fehlt, nicht sichtbar oder gelöscht ist, steht ohne Unterschied nicht darin, ebenso als Dokument hochgeladene oder angehängte .eml",
          content: json({
            type: "object",
            required: ["vorhanden"],
            properties: {
              vorhanden: {
                type: "array",
                items: {
                  type: "object",
                  required: ["messageId", "dokumentId"],
                  properties: {
                    messageId: { type: "string", description: "Geschrieben wie in der Anfrage" },
                    dokumentId: {
                      ...uuid,
                      description:
                        "Bei mehreren Mails mit dieser Message-ID die zuerst archivierte, die der Zugang sieht",
                    },
                  },
                },
              },
            },
          }),
        },
        "400": fehler,
        "413": fehler,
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
                  "Mails, Ordner oder Anhänge einer Outlook-Datei, die sich nicht übernehmen ließen; fehlt, wenn alles gelesen ist",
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
