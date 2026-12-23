import { passkey } from "@better-auth/passkey";
import { oidcAccountId, withBaseline } from "@speicherstadt/auth-baseline";
import { checkSetupCode } from "@speicherstadt/auth-security/setup-code";
import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { genericOAuth, twoFactor } from "better-auth/plugins";
import type { Me } from "../shared/api/access.ts";
import type { Role } from "../shared/roles.ts";
import type { Datenbank } from "./db/client.ts";
import * as schema from "./db/schema.ts";
import { eingerichtet } from "./db/status.ts";
import { CLIENT_IP_HEADER } from "./http/client-ip.ts";
import { EINLADUNG_HEADER, EINRICHTUNGSCODE_HEADER, einloesen, offen, zugangLaden } from "./zugang/einladungen.ts";
import { anmeldewegAus, nurPasskey } from "./zugang/zwei-faktor.ts";

export { oidcSubject as oidcKennung } from "@speicherstadt/auth-baseline";

const forbidden = (message: string) => new APIError("FORBIDDEN", { message });

/*
 * Anmeldung mit Better Auth, wie in Haben: E-Mail und Passwort. Das erste Konto ist der Inhaber und braucht den
 * Einrichtungscode aus dem Server-Log, damit auf einer frischen Installation nicht der Erste, der die Seite findet,
 * Inhaber wird. Jedes weitere Konto entsteht nur mit einer Einladung und bekommt deren Rolle.
 */
/** Anmeldung über einen OpenID-Connect-Anbieter (Firmenkonto); der Callback ist /api/auth/callback/oidc */
export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Name auf dem Knopf „Anmelden mit …“ */
  name: string;
}
export const OIDC_PROVIDER = "oidc";

export function createAuth({
  db,
  secret,
  baseURL,
  setupCode,
  rateLimit = true,
  oidc,
}: {
  db: Datenbank;
  secret: string;
  baseURL: string;
  setupCode: string;
  /** Anmeldeversuche begrenzen; nur Tests schalten das ab, die viele Konten in kurzer Zeit anlegen */
  rateLimit?: boolean;
  oidc?: OidcConfig;
}) {
  const origin = new URL(baseURL);
  return betterAuth(
    withBaseline(
      {
        appName: "Belegt",
        baseURL,
        secret,
        basePath: "/api/auth",
        database: drizzleAdapter(db, { provider: "pg", schema }),
        emailAndPassword: { enabled: true },
        // Mit dem Anbieter verbindet nur, wer angemeldet ist (link-social): Belegt bestätigt keine Adressen, und wer einen
        // Einladungslink öffnet, wählt seine Adresse selbst; eine Verknüpfung über die Adresse wäre daher unsicher. Danach
        // meldet der Anbieter über sein sub an. Neue Konten entstehen weiter nur mit Einladung (Hook unten).
        // Ob der Anbieter die Adresse bestätigt, zählt deshalb auch nicht (Microsoft Entra sendet email_verified gar nicht):
        // trustedProviders erlaubt das Verbinden ohne, disableImplicitLinking (aus withBaseline) verbietet weiter jede Verknüpfung über die Adresse.
        account: {
          accountLinking: {
            enabled: true,
            allowDifferentEmails: true,
            trustedProviders: [OIDC_PROVIDER],
          },
        },
        plugins: [
          // TOTP mit Backup-Codes (node_modules/better-auth/dist/plugins/two-factor/): Geheimnis und Backup-Codes verschlüsselt
          // Better Auth mit BETTER_AUTH_SECRET. Nach dem Passwort verlangt der Hook des Plugins den zweiten Schritt; je
          // Anmeldung fünf Versuche, nach zehn Fehlern ist der Zugang 15 Minuten gesperrt, dazu die Grenze aus withBaseline
          twoFactor({ issuer: "Belegt", backupCodeOptions: { amount: 10, length: 10 } }),
          // Passkeys (node_modules/@better-auth/passkey/dist/index.mjs): Herkunft und Name der Seite fest aus BETTER_AUTH_URL,
          // nicht aus dem Origin-Header der Anfrage
          passkey({ rpID: origin.hostname, rpName: "Belegt", origin: origin.origin }),
          ...(oidc
            ? [
                genericOAuth({
                  config: [
                    {
                      providerId: OIDC_PROVIDER,
                      discoveryUrl: `${oidc.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
                      clientId: oidc.clientId,
                      clientSecret: oidc.clientSecret,
                      scopes: ["openid", "profile", "email"],
                      pkce: true,
                      authentication: "basic",
                      requireIdTokenVerification: true,
                      disableImplicitSignUp: true,
                      mapProfileToUser: (profile) => ({ emailVerified: profile.email_verified === true }),
                      // Ein sub gilt nur beim Anbieter, der es vergibt: nach einem Wechsel von OIDC_ISSUER passt kein altes Konto
                      accountSubject: oidcAccountId(oidc.issuer),
                    },
                  ],
                }),
              ]
            : []),
        ],
        user: {
          additionalFields: {
            role: { type: "string", input: false, required: false },
            // Zeitraum eines Prüfers als JJJJ-MM-TT; nur der Hook setzt ihn aus der Einladung
            zeitraumVon: { type: "string", input: false, required: false },
            zeitraumBis: { type: "string", input: false, required: false },
            // Recht und Sichtbereich eines Mitarbeiters, ebenso nur aus der Einladung
            recht: { type: "string", input: false, required: false },
            sichtbereich: { type: "json", input: false, required: false },
          },
        },
        // Wie die Sitzung entstand, für die Pflicht zum zweiten Faktor (server/zugang/zwei-faktor.ts)
        session: { additionalFields: { anmeldeweg: { type: "string", input: false, required: false } } },
        hooks: {
          before: createAuthMiddleware(async (ctx) => {
            if (ctx.path !== "/sign-up/email") return;
            const token = ctx.headers?.get(EINLADUNG_HEADER);
            if (token) {
              if (!(await offen(db, token)))
                throw forbidden("Die Einladung ist ungültig, abgelaufen oder schon eingelöst.");
            } else if (await eingerichtet(db)) {
              throw forbidden("Belegt ist bereits eingerichtet. Weitere Zugänge gibt es nur per Einladung.");
            } else if (!checkSetupCode(ctx.headers?.get(EINRICHTUNGSCODE_HEADER), setupCode)) {
              throw forbidden("Der Einrichtungscode stimmt nicht.");
            }
          }),
          // Wer Passkeys, aber kein TOTP hat, meldet sich mit dem Passkey an: das Passwort allein wäre ein Faktor weniger,
          // als der Zugang eingerichtet hat. Erst nach dem richtigen Passwort, sonst verriete die Antwort, wer Passkeys hat
          after: createAuthMiddleware(async (ctx) => {
            if (ctx.path !== "/sign-in/email") return;
            const newSession = ctx.context.newSession;
            if (!newSession || (newSession.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) return;
            if (!(await nurPasskey(db, newSession.user.id))) return;
            await ctx.context.internalAdapter.deleteSession(newSession.session.token);
            ctx.context.setNewSession(null);
            deleteSessionCookie(ctx, true);
            throw forbidden("Dieser Zugang meldet sich mit seinem Passkey an.");
          }),
        },
        databaseHooks: {
          // Ein entzogener Zugang meldet sich nicht mehr an, auch nicht über den OIDC-Anbieter
          // Jede Sitzung merkt sich ihren Anmeldeweg (Passwort, zweiter Faktor, Passkey, OIDC)
          session: {
            create: {
              before: async (sitzung, ctx) => {
                if ((await zugangLaden(db, sitzung.userId))?.entzogenAm) throw forbidden("Dieser Zugang ist entzogen.");
                return { data: { ...sitzung, anmeldeweg: anmeldewegAus(ctx?.path) } };
              },
            },
          },
          user: {
            create: {
              before: async (user, ctx) => {
                if (ctx?.path !== "/sign-up/email")
                  throw forbidden("Konten entstehen nur über Einrichtung oder Einladung.");
                const token = ctx.headers?.get(EINLADUNG_HEADER);
                if (token) {
                  const access = await einloesen(db, token, user.email);
                  if (!access) throw forbidden("Die Einladung ist ungültig, abgelaufen oder schon eingelöst.");
                  return {
                    data: {
                      ...user,
                      role: access.rolle satisfies Role,
                      zeitraumVon: access.zeitraum?.von ?? null,
                      zeitraumBis: access.zeitraum?.bis ?? null,
                      recht: access.recht ?? null,
                      sichtbereich: access.sichtbereich ?? null,
                    },
                  };
                }
                // Der eindeutige Index user_inhaber_single verhindert zwei Inhaber auch bei gleichzeitiger Einrichtung
                if (await eingerichtet(db))
                  throw forbidden("Belegt ist bereits eingerichtet. Weitere Zugänge gibt es nur per Einladung.");
                return { data: { ...user, role: "inhaber" satisfies Role } };
              },
            },
          },
        },
      },
      { clientIpHeader: CLIENT_IP_HEADER, rateLimit: rateLimit },
    ),
  );
}

export type Auth = ReturnType<typeof createAuth>;

export type AuthenticatedUser = Me;
