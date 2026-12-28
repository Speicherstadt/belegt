import { z } from "zod";
import { parseTrustedProxies } from "./http/client-ip.ts";

/** Einstellungen aus der Umgebung; fehlt etwas Nötiges, startet der Server nicht. */
const EnvironmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Postgres; nur der Server braucht sie, Tests nutzen TEST_DATABASE_URL */
  DATABASE_URL: z.string().url().optional(),
  /** Eigentümer der Datenbank, nur für Migrationen und die Rechte der App-Anmeldung (docs/absicherung.md) */
  MIGRATION_DATABASE_URL: z.string().url().optional(),
  /** Wurzel des Dateispeichers (Dateien unter ihrem SHA-256) */
  DOCUMENTS_DIR: z.string().min(1).default("data/dokumente"),
  /** Schlüssel für Sitzungen; mindestens 32 Zeichen, etwa aus openssl rand -hex 32 */
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  /** Adresse, unter der Belegt erreichbar ist, etwa https://belegt.firma.de */
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  /** Schlüssel für Geheimnisse in der Datenbank (Passwörter von Postfächern), 32 Bytes base64 */
  BELEGT_SCHLUESSEL: z.string().min(40).optional(),
  /** Abstand zwischen zwei Abrufen der Postfächer im Worker, in Minuten */
  ABRUF_MINUTEN: z.coerce.number().int().min(1).max(1440).default(5),
  /** SMTP-Journal (bun server/smtp.ts): Port, erlaubte Empfänger (mit Komma getrennt, leer: alle), TLS-Schlüssel und -Zertifikat */
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(2525),
  SMTP_EMPFAENGER: z.string().optional(),
  /** exchange: Das Journal kommt von Exchange, seine Journalberichte auspacken (docs/smtp-journal.md#journalberichte) */
  SMTP_JOURNALBERICHTE: z.enum(["exchange"]).optional(),
  SMTP_TLS_KEY: z.string().min(1).optional(),
  SMTP_TLS_CERT: z.string().min(1).optional(),
  /** IMAP mit OAuth: beim Anbieter registrierte App (docs/postfaecher.md) */
  MICROSOFT_CLIENT_ID: z.string().min(1).optional(),
  MICROSOFT_CLIENT_SECRET: z.string().min(1).optional(),
  MICROSOFT_TENANT: z.string().min(1).optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  /** Anmeldung über einen OpenID-Connect-Anbieter (docs/einbetten.md) */
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  OIDC_NAME: z.string().min(1).default("Firmenkonto"),
  /** Dateien in einem S3-Bucket mit Object Lock statt in DOCUMENTS_DIR (docs/s3.md) */
  S3_ENDPUNKT: z.string().url().optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_ZUGANG_ID: z.string().min(1).optional(),
  S3_ZUGANG_GEHEIMNIS: z.string().min(1).optional(),
  S3_PFAD_STIL: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  S3_SPERRE_TAGE: z.coerce.number().int().min(0).max(36500).default(0),
  /** Optional: clientseitige Verschlüsselung der S3-Originale (32 Bytes base64, mit Komma getrennt für Rotation) */
  S3_SCHLUESSEL: z.string().min(40).optional(),
  /** Optional: S3-Objektnamen als HMAC-SHA256 statt Klartext-Hash (erfordert S3_SCHLUESSEL) */
  S3_PFAD_HMAC: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Zeitstempeldienst nach RFC 3161, etwa https://freetsa.org/tsr; einmal am Tag ein Zeitstempel über die Kette */
  TSA_URL: z.string().url().optional(),
  /** Sprachmodell für Vorschläge zur Einordnung, auf eigenem Server (Ollama), etwa http://ollama:11434 */
  KI_URL: z.string().url().optional(),
  KI_MODELL: z.string().min(1).optional(),
  /** „Öffnen mit …“: Name der App auf dem Knopf und ihre Adresse mit {url} (Link auf die Datei), optional {name} */
  OEFFNEN_MIT_NAME: z.string().trim().min(1).max(60).optional(),
  OEFFNEN_MIT_URL: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//.test(u) && u.includes("{url}"), "http(s)-Adresse mit {url}")
    .optional(),
  /** Vorschau-Dienst mit der Schnittstelle von Gotenberg, etwa http://gotenberg:3000; Ansichten für Office-Dateien */
  VORSCHAU_URL: z.string().url().optional(),
  /** Prüfdienst für E-Rechnungen: Validator der KoSIT als Daemon, etwa http://validator:8080 (docs/dienste.md) */
  VALIDATOR_URL: z.string().url().optional(),
  /** Ordner, den der Worker überwacht (etwa Ziel eines Scanners), im Container /var/lib/belegt/eingang */
  EINGANG_ORDNER: z.string().min(1).optional(),
  /** Unterordner im Eingangsordner als Tags (jede Ebene ein Tag, angelegt, falls es ihn nicht gibt) */
  EINGANG_ORDNER_TAGS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Durchsuchbares PDF (PDF/A-2b) für Scans, wenn Tesseract installiert ist (docs/dokument.md) */
  ARCHIVFASSUNG: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** Ordner für hochgeladene Exporte aus Paperless-ngx, den Server und Worker teilen (docs/umzug.md) */
  IMPORT_ORDNER: z.string().min(1).default("data/import"),
  /** Größte Datei eines Exports aus Paperless-ngx in GB */
  IMPORT_MAX_GB: z.coerce.number().int().min(1).max(1000).default(20),
  /** Inhalt des Barcodes auf Trennblättern, an denen ein gescannter Stapel geteilt wird */
  TRENNBLATT_CODE: z.string().trim().min(1).max(200).default("BELEGT-TRENNER"),
  /**
   * Benachrichtigungen per Mail (docs/benachrichtigungen.md#benachrichtigungen): SMTP-Server als smtp://benutzer@host:587 (STARTTLS)
   * oder smtps://…:465, Passwort getrennt (oder in der Adresse), Absender; ohne MAIL_SMTP_URL keine Mails
   */
  MAIL_SMTP_URL: z
    .string()
    .url()
    .refine((u) => /^smtps?:\/\//.test(u), "smtp:// oder smtps://")
    .optional(),
  MAIL_SMTP_PASSWORT: z.string().min(1).optional(),
  MAIL_ABSENDER: z.string().min(3).max(320).optional(),
  /** Die eine Seite, die Belegt in einem Frame zeigen darf, etwa https://portal.firma.de */
  /** Proxys, deren X-Forwarded-For gilt (Adressen oder CIDR); ohne sie zählt nur die Verbindung (docs/betrieb.md) */
  BELEGT_TRUSTED_PROXIES: z
    .string()
    .optional()
    .superRefine((text, ctx) => {
      try {
        parseTrustedProxies(text);
      } catch (err) {
        ctx.addIssue({ code: "custom", message: (err as Error).message });
      }
    }),
  BELEGT_EMBED_ORIGIN: z
    .string()
    .url()
    .transform((u) => new URL(u).origin)
    .optional(),
});

export type Env = z.infer<typeof EnvironmentSchema>;

export function readEnv(source: Record<string, string | undefined> = process.env): Env {
  // Compose übergibt eine fehlende Variable als leeren Text; sie gilt als nicht gesetzt
  const nonEmpty = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  const parsed = EnvironmentSchema.safeParse(nonEmpty);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Ungültige Einstellungen: ${errors}`);
  }
  return parsed.data;
}
