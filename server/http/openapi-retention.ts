import { RETENTION_KINDS } from "../../shared/retention.ts";

/*
 * OpenAPI für die Fristvorschau beim Einordnen (docs/fristen.md): Sitzung von Inhaber oder Steuerberatung, Mitarbeiter
 * mit dem Recht bearbeiten und Tokens mit dem Recht lesen erreichen sie auch.
 */

const date = { type: "string", format: "date" } as const;
const retentionKind = {
  type: "string",
  enum: RETENTION_KINDS,
} as const;
const json = (schema: object) => ({ "application/json": { schema } });
const errorResponse = {
  description: "Fehler",
  content: json({ type: "object", properties: { fehler: { type: "string" } } }),
};

export const retentionPaths = {
  "/api/fristen/vorschau": {
    get: {
      summary: "Frist vor dem Einordnen",
      description:
        "Rechnet wie das Einordnen, ohne etwas zu speichern; ob das Institut unter Aufsicht steht, liest der Server aus den Einstellungen. Mitarbeiter mit dem Recht bearbeiten und API-Tokens erreichen sie auch, ohne gesperrt.",
      parameters: [
        { name: "art", in: "query", required: true, schema: retentionKind },
        { name: "entstanden", in: "query", required: true, schema: date },
        {
          name: "freiwilligBis",
          in: "query",
          schema: date,
          description: "Nur bei freiwillig nötig; ein leerer Wert zählt als fehlend",
        },
      ],
      responses: {
        "200": {
          description: "Die Frist",
          content: json({
            type: "object",
            required: ["bis", "grund", "jahre"],
            properties: {
              bis: { type: ["string", "null"], format: "date", description: "Letzter Tag der Aufbewahrung" },
              grund: { type: "string", enum: ["gesetz", "freiwillig", "keine"] },
              jahre: { type: ["integer", "null"], description: "Gesetzliche Jahre; null bei freiwillig und frei" },
              gesperrt: {
                type: "boolean",
                description:
                  "Ob entstanden in einer offenen Sperre liegt; fehlt bei Mitarbeitern und API-Tokens, nur mit Sitzung von Inhaber oder Steuerberatung",
              },
            },
          }),
        },
        "400": errorResponse,
        "401": errorResponse,
      },
    },
  },
} as const;
