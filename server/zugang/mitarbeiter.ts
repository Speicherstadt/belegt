import type { Permission } from "../../shared/roles.ts";
import { OWN_ACCOUNT } from "../access/account.ts";

/*
 * Was ein Mitarbeiter aufrufen darf (docs/zugaenge.md): eine Liste wie beim Prüfer (server/zugang/pruefer.ts), alles
 * andere lehnt die Middleware mit 403 ab. Welche Dokumente er dabei sieht, entscheidet server/zugang/sicht.ts.
 * Nie: Löschungen, Sperren, Fristen (nur die Fristvorschau, ohne Sperren), Prüfung, Export, Einstellungen, Zugänge,
 * Tokens, Workflows, Regeln, Quellen, Import, Webhooks, MCP, Teilen per Link, „Öffnen mit …“, Seiten bearbeiten und
 * die Listen von Tags und Co. ändern.
 */

const LESEN = [
  /^\/api\/ich$/,
  /^\/api\/start$/,
  /^\/api\/dokumente$/,
  /^\/api\/dokumente\/[^/]+(\/(datei|ansicht|archivfassung|inhalt|mail|enthaltene-mail|verlauf|nachweis|nachweis\.pdf|vorschaubild|ableitungen|aehnliche|notizen|seiten|seiten\/\d+|seiten\/\d+\/text|suche))?$/,
  /^\/api\/(tags|dokumenttypen|korrespondenten|felder)$/,
];

/** Mit dem Recht bearbeiten: hochladen, einordnen, Ordnung setzen, Notizen; Vorschläge und Trennblatt dazu */
const BEARBEITEN_LESEN = [
  /^\/api\/dokumente\/[^/]+\/vorschlag$/,
  /^\/api\/trennblatt\.pdf$/,
  /^\/api\/fristvorlagen$/,
  /^\/api\/fristen\/vorschau$/,
];
const BEARBEITEN = [
  /^\/api\/dokumente$/,
  /^\/api\/dokumente\/sammeln$/,
  /^\/api\/dokumente\/[^/]+\/(einordnung|ordnung|notizen|notizen\/[^/]+\/zurueckziehen)$/,
];

/** Eigene gespeicherte Ansichten und Kacheln der Startseite pflegt jede Rolle; sie zeigen nur, was sie ohnehin sieht */
const EIGENE_ANSICHTEN = /^\/api\/(ansichten(\/[^/]+)?|start\/kacheln)$/;

export function mitarbeiterDarf(recht: Permission, methode: string, pfad: string): boolean {
  if (EIGENE_ANSICHTEN.test(pfad) || OWN_ACCOUNT.test(pfad)) return true;
  if (methode === "GET" || methode === "HEAD")
    return LESEN.some((r) => r.test(pfad)) || (recht === "bearbeiten" && BEARBEITEN_LESEN.some((r) => r.test(pfad)));
  return recht === "bearbeiten" && methode === "POST" && BEARBEITEN.some((r) => r.test(pfad));
}
