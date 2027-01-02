import type { Permission } from "../../shared/roles.ts";
import { OWN_ACCOUNT } from "./account.ts";

/*
 * Was ein Mitarbeiter aufrufen darf (docs/zugaenge.md): eine Liste wie beim Prüfer (server/access/auditor-permissions.ts), alles
 * andere lehnt die Middleware mit 403 ab. Welche Dokumente er dabei sieht, entscheidet server/access/document-visibility.ts.
 * Nie: Löschungen, Sperren, Fristen (nur die Fristvorschau, ohne Sperren), Prüfung, Export, Einstellungen, Zugänge,
 * Tokens, Workflows, Regeln, Quellen, Import, Webhooks, MCP, Teilen per Link, „Öffnen mit …“, Seiten bearbeiten und
 * die Listen von Tags und Co. ändern.
 */

const READ_ROUTES = [
  /^\/api\/ich$/,
  /^\/api\/start$/,
  /^\/api\/dokumente$/,
  /^\/api\/dokumente\/[^/]+(\/(datei|ansicht|archivfassung|inhalt|mail|enthaltene-mail|verlauf|nachweis|nachweis\.pdf|vorschaubild|ableitungen|aehnliche|notizen|seiten|seiten\/\d+|seiten\/\d+\/text|suche))?$/,
  /^\/api\/(tags|dokumenttypen|korrespondenten|felder)$/,
];

/** Mit dem Recht bearbeiten: hochladen, einordnen, Ordnung setzen, Notizen; Vorschläge und Trennblatt dazu */
const EDITOR_READ_ROUTES = [
  /^\/api\/dokumente\/[^/]+\/vorschlag$/,
  /^\/api\/trennblatt\.pdf$/,
  /^\/api\/fristvorlagen$/,
  /^\/api\/fristen\/vorschau$/,
];
const EDITOR_WRITE_ROUTES = [
  /^\/api\/dokumente$/,
  /^\/api\/dokumente\/sammeln$/,
  /^\/api\/dokumente\/[^/]+\/(einordnung|ordnung|notizen|notizen\/[^/]+\/zurueckziehen)$/,
];

/** Eigene gespeicherte Ansichten und Kacheln der Startseite pflegt jede Rolle; sie zeigen nur, was sie ohnehin sieht */
const PERSONAL_VIEW_ROUTES = /^\/api\/(ansichten(\/[^/]+)?|start\/kacheln)$/;

/** Lesen per POST (server/http/mail.ts), mit beiden Rechten; zeigt nur Mails seiner Sicht */
const LOOKUP_ROUTE = /^\/api\/mails\/vorhanden$/;

export function employeeMayAccess(permission: Permission, method: string, path: string): boolean {
  if (PERSONAL_VIEW_ROUTES.test(path) || OWN_ACCOUNT.test(path)) return true;
  if (method === "POST" && LOOKUP_ROUTE.test(path)) return true;
  if (method === "GET" || method === "HEAD")
    return (
      READ_ROUTES.some((r) => r.test(path)) ||
      (permission === "bearbeiten" && EDITOR_READ_ROUTES.some((r) => r.test(path)))
    );
  return permission === "bearbeiten" && method === "POST" && EDITOR_WRITE_ROUTES.some((r) => r.test(path));
}
