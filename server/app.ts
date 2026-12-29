import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Status } from "../shared/api/access.ts";
import { loadOpenInvitation } from "./access/invitations.ts";
import { isSetupComplete } from "./db/status.ts";
import { accessLogMiddleware, accessLogRoutes } from "./http/access-log.ts";
import { archiveViewRoutes } from "./http/archive-views.ts";
import { auditRoutes } from "./http/audit.ts";
import { betriebRouten } from "./http/betrieb.ts";
import { withClientIp } from "./http/client-ip.ts";
import { type App, type AppEnvironment, MAX_UPLOAD, VERSION } from "./http/common.ts";
import { companyMailboxRoutes } from "./http/company-mailboxes.ts";
import { dokumenteRouten } from "./http/dokumente.ts";
import { freigabeRouten } from "./http/freigabe.ts";
import { fristvorlagenRouten } from "./http/fristvorlagen.ts";
import { kontoRouten } from "./http/konto.ts";
import { longRequestMiddleware } from "./http/long-requests.ts";
import { mailRouten } from "./http/mail.ts";
import { notificationRoutes } from "./http/notifications.ts";
import { notizenRouten } from "./http/notizen.ts";
import { oauthRouten } from "./http/oauth.ts";
import { openapi } from "./http/openapi.ts";
import { ordnungRouten } from "./http/ordnung.ts";
import { EXPORT_PFAD, paperlessRouten } from "./http/paperless.ts";
import { quellenRouten } from "./http/quellen.ts";
import { retentionExtensionRoutes } from "./http/retention-extension.ts";
import { schnittstelleRouten } from "./http/schnittstelle.ts";
import { seitenRouten } from "./http/seiten.ts";
import { seitenbilderRouten } from "./http/seitenbilder.ts";
import { startRoutes } from "./http/start.ts";
import { staticRoutes } from "./http/static.ts";
import { teilenRouten } from "./http/teilen.ts";
import { workflowRoutes } from "./http/workflows.ts";
import { zugangPruefen, zugangRouten } from "./http/zugang.ts";

export { MAX_UPLOAD } from "./http/common.ts";

/** Ohne Anmeldung nimmt Belegt nur kleine Anfragen an: Anmelden, Einrichten, Passkeys, ein neues Passwort */
const MAX_PUBLIC_BODY = 256 * 1024;

const tooLarge = (c: Context) => c.json({ fehler: "Anfrage zu groß" }, 413);
const publicLimit = bodyLimit({ maxSize: MAX_PUBLIC_BODY, onError: tooLarge });
const uploadLimit = bodyLimit({ maxSize: MAX_UPLOAD + 1024 * 1024, onError: tooLarge });

/**
 * Die HTTP-Schnittstelle; ohne Bun.serve, damit Tests sie direkt mit app.request aufrufen. Ohne Umgebung (Datenbank,
 * Speicher, Anmeldung) antworten nur /healthz und 404. Alles unter /api außer /api/auth verlangt eine Sitzung;
 * schreiben darf nur der Inhaber, Steuerberatung und Prüfer lesen. Die Routen liegen nach Bereich in server/http/.
 */
export function createApp(environment?: AppEnvironment) {
  const app: App = new Hono();

  /** Für Container und Überwachung: antwortet, sobald der Server läuft */
  app.get("/healthz", (c) => c.json({ ok: true }));

  if (environment) {
    const { auth } = environment;
    // Better Auth bekommt die Adresse aus der Verbindung, nie aus einem Header des Clients (server/http/client-ip.ts)
    app.on(["GET", "POST"], "/api/auth/*", async (c) => {
      // Vor der Grenze: Sie ersetzt eine Anfrage ohne Längenangabe durch eine neue, und deren Adresse kennt niemand
      const address = environment.clientIp?.(c.req.raw);
      const rejected = await publicLimit(c, async () => {});
      return rejected ?? auth.handler(withClientIp(c.req.raw, address));
    });

    /** Öffentlich: Beschreibung der Schnittstelle für Programme */
    app.get("/api/openapi.json", (c) => c.json(openapi));

    /** Öffentlich: ob es schon einen Inhaber gibt (Anmelden oder Einrichten), dazu die Version */
    app.get("/api/status", async (c) =>
      c.json({
        eingerichtet: await isSetupComplete(environment.db),
        oidc: environment.oidcName ? { name: environment.oidcName } : null,
        embedOrigin: environment.embedOrigin ?? null,
        version: VERSION,
        oeffnenMit: environment.openWith ? { name: environment.openWith.name } : null,
        erechnungPruefung: !!environment.invoiceValidation,
      } satisfies Status),
    );

    /** Öffentlich: ob ein Einladungslink noch gilt und für welche Rolle (Seite /einladung/…) */
    app.get("/api/einladung/:token", async (c) => {
      const e = await loadOpenInvitation(environment.db, c.req.param("token"));
      return e ? c.json(e) : c.json({ fehler: "Die Einladung ist ungültig, abgelaufen oder schon eingelöst." }, 404);
    });

    // Zuerst die Anmeldung, dann die Größe, dann die Bereiche: Die Grenze liest eine Anfrage ohne Längenangabe ganz ein
    zugangPruefen(app, environment);

    longRequestMiddleware(app, environment);

    // Um alle Bereiche herum: Was sie herausgeben, steht vorher im Zugriffsprotokoll, wenn der Inhaber es einschaltet
    accessLogMiddleware(app, environment);

    // Bun nimmt für den Export aus Paperless-ngx große Anfragen an (server/index.ts); alle anderen bleiben bei der Grenze
    // für Uploads, auch die, die selbst keine setzen. Öffentliche Wege kommen ohne Nutzer hier an
    app.use("/api/*", (c, next) => {
      if (!c.get("nutzer")) return publicLimit(c, next);
      return c.req.path === EXPORT_PFAD ? next() : uploadLimit(c, next);
    });

    zugangRouten(app, environment);
    accessLogRoutes(app, environment);
    kontoRouten(app, environment);
    dokumenteRouten(app, environment);
    archiveViewRoutes(app, environment);
    startRoutes(app, environment);
    workflowRoutes(app, environment);
    fristvorlagenRouten(app, environment);
    retentionExtensionRoutes(app, environment);
    seitenRouten(app, environment);
    seitenbilderRouten(app, environment);
    notizenRouten(app, environment);
    ordnungRouten(app, environment);
    freigabeRouten(app, environment);
    teilenRouten(app, environment);
    mailRouten(app, environment);
    quellenRouten(app, environment);
    companyMailboxRoutes(app, environment);
    auditRoutes(app, environment);
    betriebRouten(app, environment);
    notificationRoutes(app, environment);
    schnittstelleRouten(app, environment);
    oauthRouten(app, environment);
    paperlessRouten(app, environment);
    if (environment.frontendDirectory) staticRoutes(app, environment.frontendDirectory, environment.embedOrigin);
  }

  app.notFound((c) => c.json({ fehler: "Nicht gefunden" }, 404));

  return app;
}
