import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import { findToken } from "../access/tokens.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import type { Env } from "../env.ts";
import { MAX_UPLOAD } from "../runtime.ts";
import { EmptyMailError } from "./empty-mail.ts";
import { ingestMail } from "./mail-import.ts";

/**
 * SMTP-Journal: Ein Mailserver (etwa Stalwart) schickt jede Mail zusätzlich an Belegt, das sie unverändert archiviert und
 * ihren Umschlag als Zustellung festhält; quittiert wird erst, wenn beides gespeichert ist.
 * Anmelden muss er sich mit AUTH und einem API-Token mit dem Recht schreiben als Passwort (Benutzername beliebig); so
 * gilt ein Widerruf auch hier, und im Audit-Log steht token:<Name>. Ohne TLS nur in einem geschützten Netz betreiben.
 */

export interface SmtpOptions {
  /** Nur diese Empfänger nimmt Belegt an (klein geschrieben); leer: alle */
  recipients?: string[];
  tls?: { key: Buffer; cert: Buffer };
  /** Das Journal kommt von Exchange: Journalberichte auspacken (server/mail/journal-report.ts) */
  exchangeReports?: boolean;
}

/** Die Einstellungen des Journals aus der Umgebung, für den eigenen Prozess (server/smtp.ts) */
export function smtpOptions(env: Env): SmtpOptions {
  return {
    recipients: env.SMTP_EMPFAENGER?.split(",") ?? [],
    tls:
      env.SMTP_TLS_KEY && env.SMTP_TLS_CERT
        ? { key: readFileSync(env.SMTP_TLS_KEY), cert: readFileSync(env.SMTP_TLS_CERT) }
        : undefined,
    exchangeReports: env.SMTP_JOURNALBERICHTE === "exchange",
  };
}

/**
 * Worauf das Journal lauscht: mit IPv6 auf beiden Protokollen (::), sonst nur auf IPv4. Ohne Angabe nimmt Bun immer ::
 * und scheitert auf einem System ohne IPv6 mit einer Meldung ohne Fehlercode. Darum entscheidet das System, nicht ein
 * zweiter Versuch: So bleibt jeder andere Fehler sichtbar, etwa ein belegter Port. IPv6 hat immer mindestens ::1
 */
export const listenHost = (interfaces = networkInterfaces()): "::" | "0.0.0.0" =>
  Object.values(interfaces).some((addresses) => addresses?.some((a) => a.family === "IPv6")) ? "::" : "0.0.0.0";

/** Fehler mit SMTP-Antwortcode; 4xx lässt den Absender es später noch einmal versuchen. Text nur in ASCII (RFC 5321, 2.4) */
const smtpError = (code: number, message: string) => Object.assign(new Error(message), { responseCode: code });

export function smtpServer(
  environment: DocumentEnvironment,
  { recipients = [], tls, exchangeReports = false }: SmtpOptions = {},
) {
  const allowedRecipients = new Set(recipients.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const options: SMTPServerOptions = {
    name: "belegt",
    banner: "Belegt SMTP-Journal",
    size: MAX_UPLOAD,
    // Beim Beenden: danach bekommen offene Verbindungen 421; kürzer als die 10 Sekunden, die Docker wartet
    closeTimeout: 5_000,
    authMethods: ["PLAIN", "LOGIN"],
    authOptional: false,
    // Ohne TLS-Zertifikat geht AUTH im Klartext; das ist nur im eigenen Netz vertretbar (docs/smtp-journal.md)
    allowInsecureAuth: !tls,
    secure: false,
    ...(tls ? { key: tls.key, cert: tls.cert } : { disabledCommands: ["STARTTLS"] }),
    logger: false,
    onAuth(auth, _session, callback) {
      findToken(environment.db, auth.password ?? "").then(
        (token) =>
          token?.recht === "schreiben"
            ? callback(null, { user: token.name })
            : callback(smtpError(535, "Anmeldung abgelehnt: API-Token mit dem Recht schreiben noetig")),
        () => callback(smtpError(454, "Anmeldung gerade nicht moeglich")),
      );
    },
    onRcptTo(recipient, _session, callback) {
      if (allowedRecipients.size && !allowedRecipients.has(recipient.address.toLowerCase()))
        return callback(smtpError(550, "Empfaenger hier nicht bekannt"));
      callback();
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (t: Buffer) => chunks.push(t));
      stream.on("error", (err) => callback(err));
      stream.on("end", () => {
        if ((stream as { sizeExceeded?: boolean }).sizeExceeded) return callback(smtpError(552, "Mail zu gross"));
        const raw = new Uint8Array(Buffer.concat(chunks));
        // Umschlag statt Kopfzeilen: Nur hier stehen die BCC-Empfänger (docs/smtp-journal.md#umschlag)
        const { mailFrom, rcptTo } = session.envelope;
        const envelope = { sender: mailFrom ? mailFrom.address : "", recipients: rcptTo.map((r) => r.address) };
        ingestMail(environment, raw, "mail", `token:${String(session.user)}`, { envelope, exchangeReports }).then(
          ({ id, created }) => callback(null, created ? `Archiviert ${id}` : `Schon archiviert ${id}`),
          (err) => {
            // Nur ins Log, nicht an den Absender: die Meldung kann Teile der Mail enthalten
            console.error(
              `SMTP-Journal: Aufnahme fehlgeschlagen: ${err instanceof Error ? err.message.split("\n")[0] : err}`,
            );
            // Endgültig statt „später erneut“: Leer bleibt sie, und so bekommt der Absender sie zurück
            if (err instanceof EmptyMailError) return callback(smtpError(554, "Die Mail ist leer, nicht archiviert"));
            callback(smtpError(451, "Aufnahme fehlgeschlagen, bitte spaeter erneut"));
          },
        );
      });
    },
  };
  return new SMTPServer(options);
}
