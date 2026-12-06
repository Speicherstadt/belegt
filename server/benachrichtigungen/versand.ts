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
  an: string[];
  betreff: string;
  text: string;
}

/** Schickt eine Mail; wirft bei einem Fehler */
export type Versender = (mail: Mail) => Promise<void>;

export interface MailKonfig {
  url: string;
  passwort?: string;
  absender: string;
}

/** Übersetzt das ältere ?tls=nein von Belegt auf ?tls=no von @speicherstadt/mail */
function normalisiereSmtpUrl(url: string): string {
  const adresse = new URL(url);
  if (adresse.searchParams.get("tls") === "nein") adresse.searchParams.set("tls", "no");
  return adresse.toString();
}

export function smtpVersender({ url, passwort, absender }: MailKonfig): Versender {
  const zugang = smtpAccessFromUrl(normalisiereSmtpUrl(url), passwort);
  const transport = createTransport(smtpOptions(zugang, { connectMs: 20_000, socketMs: 60_000 }));
  return async ({ an, betreff, text }) => {
    try {
      await transport.sendMail({ from: absender, to: an, subject: betreff, text });
    } catch (err) {
      throw new Error(errorText(err, 300));
    }
  };
}

/** Aus MAIL_SMTP_URL, MAIL_SMTP_PASSWORT und MAIL_ABSENDER; ohne MAIL_SMTP_URL keine Mails */
export function mailAusEnv(env: {
  MAIL_SMTP_URL?: string;
  MAIL_SMTP_PASSWORT?: string;
  MAIL_ABSENDER?: string;
  BETTER_AUTH_URL: string;
}): { versender: Versender; absender: string } | undefined {
  if (!env.MAIL_SMTP_URL) return undefined;
  const absender = env.MAIL_ABSENDER ?? `belegt@${new URL(env.BETTER_AUTH_URL).hostname}`;
  return {
    absender,
    versender: smtpVersender({ url: env.MAIL_SMTP_URL, passwort: env.MAIL_SMTP_PASSWORT, absender }),
  };
}
