import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import { findToken } from "../access/tokens.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import type { Env } from "../env.ts";
import { MAX_UPLOAD } from "../runtime.ts";
import { EmptyMailError } from "./empty-mail.ts";
import { mailAufnehmen } from "./import.ts";

/**
 * SMTP-Journal: Ein Mailserver (etwa Stalwart) schickt jede Mail zusätzlich an Belegt, das sie unverändert archiviert und
 * ihren Umschlag als Zustellung festhält; quittiert wird erst, wenn beides gespeichert ist.
 * Anmelden muss er sich mit AUTH und einem API-Token mit dem Recht schreiben als Passwort (Benutzername beliebig); so
 * gilt ein Widerruf auch hier, und im Audit-Log steht token:<Name>. Ohne TLS nur in einem geschützten Netz betreiben.
 */

export interface SmtpOptionen {
  /** Nur diese Empfänger nimmt Belegt an (klein geschrieben); leer: alle */
  empfaenger?: string[];
  tls?: { key: Buffer; cert: Buffer };
  /** Das Journal kommt von Exchange: Journalberichte auspacken (server/mail/journal-report.ts) */
  exchangeReports?: boolean;
}

/** Die Einstellungen des Journals aus der Umgebung, für den eigenen Prozess (server/smtp.ts) */
export function smtpOptions(env: Env): SmtpOptionen {
  return {
    empfaenger: env.SMTP_EMPFAENGER?.split(",") ?? [],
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
const smtpFehler = (code: number, meldung: string) => Object.assign(new Error(meldung), { responseCode: code });

export function smtpServer(
  umgebung: DocumentEnvironment,
  { empfaenger = [], tls, exchangeReports = false }: SmtpOptionen = {},
) {
  const erlaubt = new Set(empfaenger.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const optionen: SMTPServerOptions = {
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
    onAuth(auth, _sitzung, fertig) {
      findToken(umgebung.db, auth.password ?? "").then(
        (token) =>
          token?.recht === "schreiben"
            ? fertig(null, { user: token.name })
            : fertig(smtpFehler(535, "Anmeldung abgelehnt: API-Token mit dem Recht schreiben noetig")),
        () => fertig(smtpFehler(454, "Anmeldung gerade nicht moeglich")),
      );
    },
    onRcptTo(adresse, _sitzung, fertig) {
      if (erlaubt.size && !erlaubt.has(adresse.address.toLowerCase()))
        return fertig(smtpFehler(550, "Empfaenger hier nicht bekannt"));
      fertig();
    },
    onData(strom, sitzung, fertig) {
      const teile: Buffer[] = [];
      strom.on("data", (t: Buffer) => teile.push(t));
      strom.on("error", (err) => fertig(err));
      strom.on("end", () => {
        if ((strom as { sizeExceeded?: boolean }).sizeExceeded) return fertig(smtpFehler(552, "Mail zu gross"));
        const roh = new Uint8Array(Buffer.concat(teile));
        // Umschlag statt Kopfzeilen: Nur hier stehen die BCC-Empfänger (docs/smtp-journal.md#umschlag)
        const { mailFrom, rcptTo } = sitzung.envelope;
        const envelope = { sender: mailFrom ? mailFrom.address : "", recipients: rcptTo.map((r) => r.address) };
        mailAufnehmen(umgebung, roh, "mail", `token:${String(sitzung.user)}`, { envelope, exchangeReports }).then(
          ({ id, neu }) => fertig(null, neu ? `Archiviert ${id}` : `Schon archiviert ${id}`),
          (err) => {
            // Nur ins Log, nicht an den Absender: die Meldung kann Teile der Mail enthalten
            console.error(
              `SMTP-Journal: Aufnahme fehlgeschlagen: ${err instanceof Error ? err.message.split("\n")[0] : err}`,
            );
            // Endgültig statt „später erneut“: Leer bleibt sie, und so bekommt der Absender sie zurück
            if (err instanceof EmptyMailError) return fertig(smtpFehler(554, "Die Mail ist leer, nicht archiviert"));
            fertig(smtpFehler(451, "Aufnahme fehlgeschlagen, bitte spaeter erneut"));
          },
        );
      });
    },
  };
  return new SMTPServer(optionen);
}
