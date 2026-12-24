import { describe, expect, it } from "vitest";
import { readEnv } from "../env.ts";
import { smtpOptions } from "./smtp.ts";

/* Womit server/smtp.ts das Journal startet: die Variablen, wie Compose sie übergibt (leer heißt nicht gesetzt) */
describe("Einstellungen des SMTP-Journals", () => {
  it("packt Journalberichte nur mit SMTP_JOURNALBERICHTE=exchange aus", () => {
    expect(smtpOptions(readEnv({ SMTP_JOURNALBERICHTE: "exchange" })).exchangeReports).toBe(true);
    expect(smtpOptions(readEnv({ SMTP_JOURNALBERICHTE: "" })).exchangeReports).toBe(false);
    expect(smtpOptions(readEnv({})).exchangeReports).toBe(false);
    expect(() => readEnv({ SMTP_JOURNALBERICHTE: "ja" })).toThrow(/SMTP_JOURNALBERICHTE/);
  });

  it("übernimmt Empfänger und bleibt ohne Zertifikat ohne TLS", () => {
    expect(smtpOptions(readEnv({ SMTP_EMPFAENGER: "a@example.org,b@example.org" }))).toMatchObject({
      empfaenger: ["a@example.org", "b@example.org"],
      tls: undefined,
    });
  });
});
