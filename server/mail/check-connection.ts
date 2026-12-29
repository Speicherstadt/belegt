import type { z } from "zod";
import type { MailboxCheckReason } from "../../shared/api/operations.ts";
import { checkJmapMailbox, type JmapFetch } from "./jmap.ts";
import type { Folder, MailboxConnection, MailboxSourceInput, OpenImapMailbox } from "./polling.ts";

/** Wie lange die Prüfung einer neuen Verbindung höchstens dauert, bevor sie mit „zeit“ abbricht */
export const MAILBOX_CHECK_TIMEOUT_MS = 15_000;

export type CheckReason = MailboxCheckReason;
export type ConnectionCheck = { ok: true } | { ok: false; grund: CheckReason; details: string };

/** Kurzer Satz je Grund für die Antwort der Schnittstelle */
export const REASON_MESSAGES: Record<CheckReason, string> = {
  anmeldung: "Die Anmeldung beim Postfach ist fehlgeschlagen",
  server: "Der Server ist nicht erreichbar",
  ordner: "Den Ordner gibt es im Postfach nicht",
  zeit: "Der Server hat nicht rechtzeitig geantwortet",
  unbekannt: "Die Verbindung zum Postfach ist fehlgeschlagen",
};

// Fehlercodes aus Node (Socket, DNS) und imapflow (dist/esm/errors.js), die nach einem Server ohne Verbindung aussehen
const UNREACHABLE_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "NoConnection",
  "EConnectionClosed",
  "ClosedAfterConnectText",
  "ClosedAfterConnectTLS",
]);
const TIMEOUT_CODES = new Set(["ETIMEDOUT", "ETIMEOUT", "CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"]);
// TLS: Zertifikat abgelaufen, selbst signiert, falscher Name, falsches Protokoll
const TLS_ERROR = /^(ERR_(TLS|SSL)|EPROTO|ETLS|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/;
const FOLDER_MISSING =
  /nonexistent|doesn'?t exist|does not exist|no such mailbox|unknown mailbox|(folder|mailbox).*not (be )?found|^JMAP: Ordner/i;

type ErrorDetails = {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  authenticationFailed?: unknown;
  serverResponseCode?: unknown;
  responseText?: unknown;
};

/** Ordnet einen Fehler von imapflow, Node oder fetch einem Grund zu; liest nur Felder, gibt das Objekt nie weiter */
export function classifyMailboxError(err: unknown): CheckReason {
  const e = (typeof err === "object" && err ? err : {}) as ErrorDetails;
  // fetch verpackt den Socket-Fehler in cause
  const code = String(e.code ?? (e as { cause?: ErrorDetails }).cause?.code ?? "");
  const serverResponse = String(e.serverResponseCode ?? "");
  const text = String(e.responseText ?? e.message ?? "");
  if (
    e.authenticationFailed ||
    /^AUTH(ENTICATION|ORIZATION)FAILED$/.test(serverResponse) ||
    /^JMAP: Antwort 40[13]$/.test(text)
  )
    return "anmeldung";
  if (serverResponse === "NONEXISTENT" || FOLDER_MISSING.test(text)) return "ordner";
  if (TIMEOUT_CODES.has(code) || e.name === "TimeoutError") return "zeit";
  if (UNREACHABLE_CODES.has(code) || TLS_ERROR.test(code) || /^JMAP: (Antwort \d+|Adresse auf fremdem)/.test(text))
    return "server";
  if (text === "fetch failed") return "server";
  return "unbekannt";
}

/** Feste Antwort, wenn der Text des Servers ein Geheimnis enthält; Teile davon zu schwärzen würde kurze Geheimnisse verraten */
export const REDACTED_REPLY_MESSAGE = "Antwort des Servers enthielt Zugangsdaten und wurde entfernt";

/**
 * Formen, in denen ein Server ein Geheimnis zurückgeben kann: roh, IMAP-quoted (imapflow schickt \ und " escaped),
 * URL-kodiert, als latin1 gelesene UTF-8-Bytes (imapflow liest eine Zeile ohne Tag so) und Base64 in allen drei
 * Versätzen (PLAIN, Basic, XOAUTH2 und OAUTHBEARER setzen es mitten in eine Zeile); von den Base64-Zeichen bleiben nur
 * die, die allein vom Geheimnis abhängen. Ein einzelnes Ersatzzeichen wird über Buffer zu U+FFFD, wie es auch gespeichert wird.
 * shortcut: Kein Abgleich eines gekürzten Echos (Präfix); bei Bedarf Mindestlänge und Präfixvergleich ergänzen.
 */
function credentialVariants(secrets: string[]): string[] {
  const quoted = (s: string) => s.replace(/[\\"]/g, "\\$&");
  return secrets.filter(Boolean).flatMap((g) => {
    const norm = Buffer.from(g).toString();
    const latin1 = Buffer.from(g).toString("latin1");
    const base64 = [0, 1, 2].map((i) => {
      const bytes = Buffer.from("x".repeat(i) + g);
      return bytes.toString("base64").slice(Math.ceil((i * 8) / 6), Math.floor((bytes.length * 8) / 6));
    });
    return [g, quoted(g), norm, quoted(norm), encodeURIComponent(norm), latin1, quoted(latin1), ...base64].filter(
      Boolean,
    );
  });
}

/** Nur der Text des Fehlers, auf 500 Zeichen gekürzt; enthält er ein Geheimnis in einer der Formen (ohne Groß-/Kleinschreibung), nur ein fester Satz */
export function sanitizeMailboxError(err: unknown, secrets: string[]): string {
  const e = (typeof err === "object" && err ? err : {}) as ErrorDetails;
  const raw = String(e.responseText || e.message || err);
  const lowercase = raw.toLowerCase();
  return credentialVariants(secrets).some((v) => lowercase.includes(v.toLowerCase()))
    ? REDACTED_REPLY_MESSAGE
    : raw.slice(0, 500);
}

/** Fester Satz für einen Fehler der eigenen Datenbank: Drizzle hängt Anweisung und Parameter (Token, Host, Benutzer, Hashes) an */
export const DATABASE_ERROR_MESSAGE = "Der Abruf ist an der Datenbank gescheitert";

/** Was am Postfach steht: bei erkanntem Grund nur der feste Satz, sonst nur err.message (nie die Rohantwort des Servers) */
export function describePollError(err: unknown, secrets: string[]): string {
  const e = err as { message?: unknown; query?: unknown; params?: unknown } | null;
  if (String(e?.message).startsWith("Failed query") || (e?.query !== undefined && e?.params !== undefined))
    return DATABASE_ERROR_MESSAGE;
  const reason = classifyMailboxError(err);
  if (reason !== "unbekannt") return REASON_MESSAGES[reason];
  return sanitizeMailboxError({ message: (err as ErrorDetails | null)?.message ?? err }, secrets);
}

/** Führt lauf aus und wirft nach zeitMs mit „zeit“; was dann noch läuft, darf im Stillen scheitern */
async function fetchWithDeadline<T>(check: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("Zeitüberschreitung"), { code: "ETIMEOUT" })), timeoutMs);
  });
  const connectionCheck = check();
  try {
    return await Promise.race([connectionCheck, deadline]);
  } finally {
    clearTimeout(timer);
    connectionCheck.catch(() => {});
  }
}

/**
 * Meldet sich per IMAP an, öffnet den Ordner und liest die Ordnerliste. Ein nach der Frist noch öffnendes Postfach
 * schließt sich selbst, sobald es da ist (finally).
 * shortcut: IMAP hat kein Signal, imapflow läuft bis zu seinem socketTimeout weiter
 */
export const checkImapMailbox = (
  connection: MailboxConnection,
  openMailbox: OpenImapMailbox,
  timeoutMs = MAILBOX_CHECK_TIMEOUT_MS,
): Promise<Folder[]> =>
  fetchWithDeadline(async () => {
    const mailbox = await openMailbox(connection);
    try {
      return (await mailbox.folder?.()) ?? [];
    } finally {
      await mailbox.close().catch(() => {});
    }
  }, timeoutMs);

/**
 * Prüft vor dem Speichern, ob die Verbindung steht. IMAP: anmelden und Ordner öffnen, dann die Ordnerliste. JMAP:
 * Sitzung, Ordnerliste, und der Ordner muss darunter sein. Nach timeoutMs bricht sie mit „zeit“ ab; eine dann noch
 * aufgehende Verbindung wird geschlossen.
 */
export async function checkMailboxConnection(
  input: z.infer<typeof MailboxSourceInput>,
  openMailbox: OpenImapMailbox,
  { fetchRequest, timeoutMs = MAILBOX_CHECK_TIMEOUT_MS }: { fetchRequest?: JmapFetch; timeoutMs?: number } = {},
): Promise<ConnectionCheck> {
  const connection: MailboxConnection = {
    host: input.host,
    port: input.port,
    tls: input.tls,
    username: input.benutzer,
    password: input.passwort,
    folder: input.ordner,
  };
  const jmap = async () => {
    // Nach der Frist bricht der Abruf selbst ab
    const signal = AbortSignal.timeout(timeoutMs);
    const begrenzt: JmapFetch = (url, init) => (fetchRequest ?? fetch)(url, { ...init, signal });
    if (!(await checkJmapMailbox(connection, begrenzt)))
      throw new Error(`JMAP: Ordner ${connection.folder} nicht gefunden`);
  };
  try {
    await (input.art === "jmap"
      ? fetchWithDeadline(jmap, timeoutMs)
      : checkImapMailbox(connection, openMailbox, timeoutMs));
    return { ok: true };
  } catch (err) {
    return { ok: false, grund: classifyMailboxError(err), details: sanitizeMailboxError(err, [input.passwort]) };
  }
}
