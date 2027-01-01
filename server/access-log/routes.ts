import type { AccessKind } from "../../shared/access-log.ts";

/*
 * Wie jede Route zählt, die zu einem Dokument gehört (docs/zugriffsprotokoll.md#zugriffsprotokoll). Eine neue Route
 * gehört hierher; routes.test.ts schlägt fehl, bis sie eingeordnet ist.
 */

export type RouteRule =
  /** Ein Zugriff auf das Dokument :id */
  | { kind: AccessKind; documents: "path" /** Schreibt, bevor der Eintrag entsteht */; saves?: true }
  /** Die Route meldet selbst, was hinausgeht (accessReporter), sonst gibt es keine Antwort */
  | { kind: AccessKind; documents: "reported" }
  /** Kein eigener Eintrag, mit Grund */
  | { not: string };

const opened: RouteRule = { kind: "geoeffnet", documents: "path" };
const download = (kind: AccessKind): RouteRule => ({ kind, documents: "path" });
const LIST = { not: "nennt andere Dokumente wie eine Liste" };
const WRITES = { not: "antwortet nur mit dem Geschriebenen; das steht mit Person im Audit-Log" };

export const ROUTE_RULES: Record<string, RouteRule> = {
  // Was die Dokumentseite lädt, ergibt zusammen ein Öffnen (OPENING_MINUTES)
  "GET /api/dokumente/:id": opened,
  "GET /api/dokumente/:id/inhalt": opened,
  "GET /api/dokumente/:id/mail": opened,
  "GET /api/dokumente/:id/zustellungen": opened,
  "GET /api/dokumente/:id/verlauf": opened,
  "GET /api/dokumente/:id/notizen": opened,
  // Titel und Begründung kommen aus dem Inhalt; nur die Dokumentseite lädt sie, keine Liste
  "GET /api/dokumente/:id/vorschlag": opened,
  "GET /api/dokumente/:id/nachweis": opened,
  "GET /api/dokumente/:id/nachweis.pdf": opened,
  // Damit beginnt die Vorschau eines PDFs, auch die schnelle aus der Liste, die keine Angaben lädt. Bild und Text einer
  // Seite und die Suche geben auch direkt aufgerufen Inhalt heraus; in der Vorschau gehören sie zum selben Öffnen
  "GET /api/dokumente/:id/seiten": opened,
  "GET /api/dokumente/:id/seiten/:nr": opened,
  "GET /api/dokumente/:id/seiten/:nr/text": opened,
  "GET /api/dokumente/:id/suche": opened,

  "GET /api/dokumente/:id/datei": download("original"),
  "GET /api/dokumente/:id/enthaltene-mail": download("enthaltene_mail"),
  "GET /api/dokumente/:id/archivfassung": download("durchsuchbar"),
  "GET /api/dokumente/:id/ansicht": download("ansicht"),
  // Eingetragen wird, wer den Link bekommt; danach ist keine Person mehr bekannt
  "POST /api/dokumente/:id/freigabe": download("oeffnen_mit"),
  // Eingetragen, unmittelbar bevor die Mail ans Postfach geht; lag sie schon dort, geht nichts hinaus
  "POST /api/dokumente/:id/zuruecklegen": { kind: "zurueckgelegt", documents: "reported" },
  "GET /api/freigabe/:token": { not: "schon beim Anlegen des Links eingetragen" },
  "GET /api/geteilt/:token": { not: "jeder Abruf eines geteilten Links steht schon im Audit-Log" },

  "GET /api/dokumente/zip": { kind: "zip", documents: "reported" },
  "GET /api/export": { kind: "z3", documents: "reported" },
  "GET /api/mcp": { not: "trägt je Werkzeug ein (server/mcp/protokoll.ts)" },
  "POST /api/mcp": { not: "trägt je Werkzeug ein (server/mcp/protokoll.ts)" },
  "DELETE /api/mcp": { not: "liefert nichts" },

  "GET /api/dokumente/:id/vorschaubild": { not: "kleines Bild in Listen" },
  "GET /api/dokumente": LIST,
  "POST /api/mails/vorhanden": LIST,
  "GET /api/dokumente/:id/aehnliche": LIST,
  "GET /api/dokumente/:id/ableitungen": LIST,
  "GET /api/dokumente/:id/links": { not: "nennt nur Links" },
  "GET /api/dokumente/:id/weitergaben": { not: "nennt nur Weitergaben" },

  "POST /api/dokumente": WRITES,
  "POST /api/dokumente/sammeln": WRITES,
  "POST /api/dokumente/zusammenfuegen": WRITES,
  "POST /api/dokumente/:id/einordnung": WRITES,
  "POST /api/dokumente/:id/verlaengerung": WRITES,
  "POST /api/dokumente/:id/loeschung": WRITES,
  "POST /api/dokumente/:id/seiten": WRITES,
  "POST /api/dokumente/:id/notizen": WRITES,
  "POST /api/dokumente/:id/notizen/:notiz/zurueckziehen": WRITES,
  // Antwortet mit allen Tags und Feldwerten, auch wenn sich nichts geändert hat
  "POST /api/dokumente/:id/ordnung": { kind: "geoeffnet", documents: "path", saves: true },
  "POST /api/dokumente/:id/links": WRITES,
  "POST /api/dokumente/:id/links/:link/widerrufen": WRITES,
};
