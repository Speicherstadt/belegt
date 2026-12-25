import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Status } from "../shared/api/access.ts";
import { loadOpenInvitation } from "./access/invitations.ts";
import { eingerichtet } from "./db/status.ts";
import { accessLogMiddleware, accessLogRoutes } from "./http/access-log.ts";
import { archiveViewRoutes } from "./http/archive-views.ts";
import { benachrichtigungenRouten } from "./http/benachrichtigungen.ts";
import { betriebRouten } from "./http/betrieb.ts";
import { mitClientIp } from "./http/client-ip.ts";
import { companyMailboxRoutes } from "./http/company-mailboxes.ts";
import { dokumenteRouten } from "./http/dokumente.ts";
import { freigabeRouten } from "./http/freigabe.ts";
import { fristvorlagenRouten } from "./http/fristvorlagen.ts";
import { type App, type AppUmgebung, MAX_UPLOAD, VERSION } from "./http/gemeinsam.ts";
import { kontoRouten } from "./http/konto.ts";
import { longRequestMiddleware } from "./http/long-requests.ts";
import { mailRouten } from "./http/mail.ts";
import { notizenRouten } from "./http/notizen.ts";
import { oauthRouten } from "./http/oauth.ts";
import { openapi } from "./http/openapi.ts";
import { ordnungRouten } from "./http/ordnung.ts";
import { EXPORT_PFAD, paperlessRouten } from "./http/paperless.ts";
import { pruefungRouten } from "./http/pruefung.ts";
import { quellenRouten } from "./http/quellen.ts";
import { retentionExtensionRoutes } from "./http/retention-extension.ts";
import { schnittstelleRouten } from "./http/schnittstelle.ts";
import { seitenRouten } from "./http/seiten.ts";
import { seitenbilderRouten } from "./http/seitenbilder.ts";
import { startRoutes } from "./http/start.ts";
import { statischRouten } from "./http/statisch.ts";
import { teilenRouten } from "./http/teilen.ts";
import { workflowsRouten } from "./http/workflows.ts";
import { zugangPruefen, zugangRouten } from "./http/zugang.ts";

export { MAX_UPLOAD } from "./http/gemeinsam.ts";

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
export function createApp(umgebung?: AppUmgebung) {
  const app: App = new Hono();

  /** Für Container und Überwachung: antwortet, sobald der Server läuft */
  app.get("/healthz", (c) => c.json({ ok: true }));

  if (umgebung) {
    const { auth } = umgebung;
    // Better Auth bekommt die Adresse aus der Verbindung, nie aus einem Header des Clients (server/http/client-ip.ts)
    app.on(["GET", "POST"], "/api/auth/*", async (c) => {
      // Vor der Grenze: Sie ersetzt eine Anfrage ohne Längenangabe durch eine neue, und deren Adresse kennt niemand
      const address = umgebung.clientIp?.(c.req.raw);
      const rejected = await publicLimit(c, async () => {});
      return rejected ?? auth.handler(mitClientIp(c.req.raw, address));
    });

    /** Öffentlich: Beschreibung der Schnittstelle für Programme */
    app.get("/api/openapi.json", (c) => c.json(openapi));

    /** Öffentlich: ob es schon einen Inhaber gibt (Anmelden oder Einrichten), dazu die Version */
    app.get("/api/status", async (c) =>
      c.json({
        eingerichtet: await eingerichtet(umgebung.db),
        oidc: umgebung.oidcName ? { name: umgebung.oidcName } : null,
        embedOrigin: umgebung.embedOrigin ?? null,
        version: VERSION,
        oeffnenMit: umgebung.oeffnenMit ? { name: umgebung.oeffnenMit.name } : null,
        erechnungPruefung: !!umgebung.erechnungPruefung,
      } satisfies Status),
    );

    /** Öffentlich: ob ein Einladungslink noch gilt und für welche Rolle (Seite /einladung/…) */
    app.get("/api/einladung/:token", async (c) => {
      const e = await loadOpenInvitation(umgebung.db, c.req.param("token"));
      return e ? c.json(e) : c.json({ fehler: "Die Einladung ist ungültig, abgelaufen oder schon eingelöst." }, 404);
    });

    // Zuerst die Anmeldung, dann die Größe, dann die Bereiche: Die Grenze liest eine Anfrage ohne Längenangabe ganz ein
    zugangPruefen(app, umgebung);

    longRequestMiddleware(app, umgebung);

    // Um alle Bereiche herum: Was sie herausgeben, steht vorher im Zugriffsprotokoll, wenn der Inhaber es einschaltet
    accessLogMiddleware(app, umgebung);

    // Bun nimmt für den Export aus Paperless-ngx große Anfragen an (server/index.ts); alle anderen bleiben bei der Grenze
    // für Uploads, auch die, die selbst keine setzen. Öffentliche Wege kommen ohne Nutzer hier an
    app.use("/api/*", (c, next) => {
      if (!c.get("nutzer")) return publicLimit(c, next);
      return c.req.path === EXPORT_PFAD ? next() : uploadLimit(c, next);
    });

    zugangRouten(app, umgebung);
    accessLogRoutes(app, umgebung);
    kontoRouten(app, umgebung);
    dokumenteRouten(app, umgebung);
    archiveViewRoutes(app, umgebung);
    startRoutes(app, umgebung);
    workflowsRouten(app, umgebung);
    fristvorlagenRouten(app, umgebung);
    retentionExtensionRoutes(app, umgebung);
    seitenRouten(app, umgebung);
    seitenbilderRouten(app, umgebung);
    notizenRouten(app, umgebung);
    ordnungRouten(app, umgebung);
    freigabeRouten(app, umgebung);
    teilenRouten(app, umgebung);
    mailRouten(app, umgebung);
    quellenRouten(app, umgebung);
    companyMailboxRoutes(app, umgebung);
    pruefungRouten(app, umgebung);
    betriebRouten(app, umgebung);
    benachrichtigungenRouten(app, umgebung);
    schnittstelleRouten(app, umgebung);
    oauthRouten(app, umgebung);
    paperlessRouten(app, umgebung);
    if (umgebung.oberflaeche) statischRouten(app, umgebung.oberflaeche, umgebung.embedOrigin);
  }

  app.notFound((c) => c.json({ fehler: "Nicht gefunden" }, 404));

  return app;
}
