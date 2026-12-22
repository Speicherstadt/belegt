import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { MAX_UPLOAD } from "../grundlagen.ts";
import { finden } from "../zugang/tokens.ts";
import { ingestMail } from "./mail-import.ts";

/**
 * SMTP-Journal: Ein Mailserver (etwa Stalwart) schickt jede Mail zusätzlich an Belegt, das sie unverändert archiviert.
 * Anmelden muss er sich mit AUTH und einem API-Token mit dem Recht schreiben als Passwort (Benutzername beliebig); so
 * gilt ein Widerruf auch hier, und im Audit-Log steht token:<Name>. Ohne TLS nur in einem geschützten Netz betreiben.
 */

export interface SmtpOptions {
  /** Nur diese Empfänger nimmt Belegt an (klein geschrieben); leer: alle */
  recipients?: string[];
  tls?: { key: Buffer; cert: Buffer };
}

/** Fehler mit SMTP-Antwortcode; 4xx lässt den Absender es später noch einmal versuchen. Text nur in ASCII (RFC 5321, 2.4) */
const smtpError = (code: number, message: string) => Object.assign(new Error(message), { responseCode: code });

export function smtpServer(environment: Umgebung, { recipients = [], tls }: SmtpOptions = {}) {
  const allowedRecipients = new Set(recipients.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const options: SMTPServerOptions = {
    name: "belegt",
    banner: "Belegt SMTP-Journal",
    size: MAX_UPLOAD,
    authMethods: ["PLAIN", "LOGIN"],
    authOptional: false,
    // Ohne TLS-Zertifikat geht AUTH im Klartext; das ist nur im eigenen Netz vertretbar (docs/eingang.md)
    allowInsecureAuth: !tls,
    secure: false,
    ...(tls ? { key: tls.key, cert: tls.cert } : { disabledCommands: ["STARTTLS"] }),
    logger: false,
    onAuth(auth, _session, callback) {
      finden(environment.db, auth.password ?? "").then(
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
        ingestMail(environment, raw, "mail", `token:${String(session.user)}`).then(
          ({ id, created }) => callback(null, created ? `Archiviert ${id}` : `Schon archiviert ${id}`),
          (err) => {
            // Nur ins Log, nicht an den Absender: die Meldung kann Teile der Mail enthalten
            console.error(
              `SMTP-Journal: Aufnahme fehlgeschlagen: ${err instanceof Error ? err.message.split("\n")[0] : err}`,
            );
            callback(smtpError(451, "Aufnahme fehlgeschlagen, bitte spaeter erneut"));
          },
        );
      });
    },
  };
  return new SMTPServer(options);
}
