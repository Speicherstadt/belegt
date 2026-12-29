import { errorText } from "@speicherstadt/mail";
import { smtpAccessFromUrl, smtpOptions } from "@speicherstadt/mail/smtp";
import { createTransport } from "nodemailer";

/*
 * Versand per SMTP mit nodemailer (MIT) und @speicherstadt/mail. MAIL_SMTP_URL nennt Server, Port und Benutzer
 * (smtp://… mit STARTTLS-Pflicht, smtps://… mit TLS); das Passwort kommt aus MAIL_SMTP_PASSWORT oder steht in der
 * Adresse. Beides kommt nur aus der Umgebung und erscheint nie in Log, Datenbank oder Oberfläche; Fehler geben nur
 * die erste Zeile der Meldung weiter, nie das Objekt.
 */

export interface Mail {
  to: string[];
  subject: string;
  text: string;
}

/** Schickt eine Mail; wirft bei einem Fehler */
export type MailSender = (mail: Mail) => Promise<void>;

export interface SmtpConfig {
  url: string;
  password?: string;
  sender: string;
}

/** Übersetzt das ältere ?tls=nein von Belegt auf ?tls=no von @speicherstadt/mail */
function normalizeSmtpUrl(url: string): string {
  const address = new URL(url);
  if (address.searchParams.get("tls") === "nein") address.searchParams.set("tls", "no");
  return address.toString();
}

export function createSmtpSender({ url, password, sender }: SmtpConfig): MailSender {
  const access = smtpAccessFromUrl(normalizeSmtpUrl(url), password);
  const transport = createTransport(smtpOptions(access));
  return async ({ to, subject, text }) => {
    try {
      await transport.sendMail({ from: sender, to: to, subject: subject, text });
    } catch (err) {
      throw new Error(errorText(err, 300));
    }
  };
}

/** Aus MAIL_SMTP_URL, MAIL_SMTP_PASSWORT und MAIL_ABSENDER; ohne MAIL_SMTP_URL keine Mails */
export function notificationMailFromEnv(env: {
  MAIL_SMTP_URL?: string;
  MAIL_SMTP_PASSWORT?: string;
  MAIL_ABSENDER?: string;
  BETTER_AUTH_URL: string;
}): { sendMail: MailSender; sender: string } | undefined {
  if (!env.MAIL_SMTP_URL) return undefined;
  const sender = env.MAIL_ABSENDER ?? `belegt@${new URL(env.BETTER_AUTH_URL).hostname}`;
  return {
    sender,
    sendMail: createSmtpSender({ url: env.MAIL_SMTP_URL, password: env.MAIL_SMTP_PASSWORT, sender }),
  };
}
