import { passkey } from "@better-auth/passkey";
import { oidcAccountId, withBaseline } from "@speicherstadt/auth-baseline";
import { checkSetupCode } from "@speicherstadt/auth-security/setup-code";
import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { genericOAuth, twoFactor } from "better-auth/plugins";
import type { Recht, Rolle, Sichtbereich } from "../shared/rollen.ts";
import type { Datenbank } from "./db/client.ts";
import * as schema from "./db/schema.ts";
import { eingerichtet } from "./db/status.ts";
import { CLIENT_IP_HEADER } from "./http/client-ip.ts";
import { EINLADUNG_HEADER, EINRICHTUNGSCODE_HEADER, einloesen, offen, zugangLaden } from "./zugang/einladungen.ts";
import { anmeldewegAus, nurPasskey } from "./zugang/zwei-faktor.ts";

export { oidcSubject as oidcKennung } from "@speicherstadt/auth-baseline";

const verboten = (message: string) => new APIError("FORBIDDEN", { message });

/*
 * Anmeldung mit Better Auth, wie in Haben: E-Mail und Passwort. Das erste Konto ist der Inhaber und braucht den
 * Einrichtungscode aus dem Server-Log, damit auf einer frischen Installation nicht der Erste, der die Seite findet,
 * Inhaber wird. Jedes weitere Konto entsteht nur mit einer Einladung und bekommt deren Rolle.
 */
/** Anmeldung über einen OpenID-Connect-Anbieter (Firmenkonto); der Callback ist /api/auth/callback/oidc */
export interface OidcKonfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Name auf dem Knopf „Anmelden mit …“ */
  name: string;
}
export const OIDC_ANBIETER = "oidc";

export function createAuth({
  db,
  secret,
  baseURL,
  einrichtungscode,
  begrenzen = true,
  oidc,
}: {
  db: Datenbank;
  secret: string;
  baseURL: string;
  einrichtungscode: string;
  /** Anmeldeversuche begrenzen; nur Tests schalten das ab, die viele Konten in kurzer Zeit anlegen */
  begrenzen?: boolean;
  oidc?: OidcKonfig;
}) {
  const herkunft = new URL(baseURL);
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
            trustedProviders: [OIDC_ANBIETER],
          },
        },
        plugins: [
          // TOTP mit Backup-Codes (node_modules/better-auth/dist/plugins/two-factor/): Geheimnis und Backup-Codes verschlüsselt
          // Better Auth mit BETTER_AUTH_SECRET. Nach dem Passwort verlangt der Hook des Plugins den zweiten Schritt; je
          // Anmeldung fünf Versuche, nach zehn Fehlern ist der Zugang 15 Minuten gesperrt, dazu die Grenze aus withBaseline
          twoFactor({ issuer: "Belegt", backupCodeOptions: { amount: 10, length: 10 } }),
          // Passkeys (node_modules/@better-auth/passkey/dist/index.mjs): Herkunft und Name der Seite fest aus BETTER_AUTH_URL,
          // nicht aus dem Origin-Header der Anfrage
          passkey({ rpID: herkunft.hostname, rpName: "Belegt", origin: herkunft.origin }),
          ...(oidc
            ? [
                genericOAuth({
                  config: [
                    {
                      providerId: OIDC_ANBIETER,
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
                throw verboten("Die Einladung ist ungültig, abgelaufen oder schon eingelöst.");
            } else if (await eingerichtet(db)) {
              throw verboten("Belegt ist bereits eingerichtet. Weitere Zugänge gibt es nur per Einladung.");
            } else if (!checkSetupCode(ctx.headers?.get(EINRICHTUNGSCODE_HEADER), einrichtungscode)) {
              throw verboten("Der Einrichtungscode stimmt nicht.");
            }
          }),
          // Wer Passkeys, aber kein TOTP hat, meldet sich mit dem Passkey an: das Passwort allein wäre ein Faktor weniger,
          // als der Zugang eingerichtet hat. Erst nach dem richtigen Passwort, sonst verriete die Antwort, wer Passkeys hat
          after: createAuthMiddleware(async (ctx) => {
            if (ctx.path !== "/sign-in/email") return;
            const neu = ctx.context.newSession;
            if (!neu || (neu.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) return;
            if (!(await nurPasskey(db, neu.user.id))) return;
            await ctx.context.internalAdapter.deleteSession(neu.session.token);
            ctx.context.setNewSession(null);
            deleteSessionCookie(ctx, true);
            throw verboten("Dieser Zugang meldet sich mit seinem Passkey an.");
          }),
        },
        databaseHooks: {
          // Ein entzogener Zugang meldet sich nicht mehr an, auch nicht über den OIDC-Anbieter
          // Jede Sitzung merkt sich ihren Anmeldeweg (Passwort, zweiter Faktor, Passkey, OIDC)
          session: {
            create: {
              before: async (sitzung, ctx) => {
                if ((await zugangLaden(db, sitzung.userId))?.entzogenAm) throw verboten("Dieser Zugang ist entzogen.");
                return { data: { ...sitzung, anmeldeweg: anmeldewegAus(ctx?.path) } };
              },
            },
          },
          user: {
            create: {
              before: async (user, ctx) => {
                if (ctx?.path !== "/sign-up/email")
                  throw verboten("Konten entstehen nur über Einrichtung oder Einladung.");
                const token = ctx.headers?.get(EINLADUNG_HEADER);
                if (token) {
                  const zugang = await einloesen(db, token, user.email);
                  if (!zugang) throw verboten("Die Einladung ist ungültig, abgelaufen oder schon eingelöst.");
                  return {
                    data: {
                      ...user,
                      role: zugang.rolle satisfies Rolle,
                      zeitraumVon: zugang.zeitraum?.von ?? null,
                      zeitraumBis: zugang.zeitraum?.bis ?? null,
                      recht: zugang.recht ?? null,
                      sichtbereich: zugang.sichtbereich ?? null,
                    },
                  };
                }
                // Der eindeutige Index user_inhaber_single verhindert zwei Inhaber auch bei gleichzeitiger Einrichtung
                if (await eingerichtet(db))
                  throw verboten("Belegt ist bereits eingerichtet. Weitere Zugänge gibt es nur per Einladung.");
                return { data: { ...user, role: "inhaber" satisfies Rolle } };
              },
            },
          },
        },
      },
      { clientIpHeader: CLIENT_IP_HEADER, rateLimit: begrenzen },
    ),
  );
}

export type Auth = ReturnType<typeof createAuth>;

export interface Angemeldet {
  id: string;
  email: string;
  role: Rolle;
  /** Nur beim Prüfer: was er sehen darf */
  zeitraum?: { von: string; bis: string };
  /** Nur beim Mitarbeiter: was er sehen darf und ob er darin bearbeitet (server/zugang/sicht.ts) */
  sichtbereich?: Sichtbereich;
  recht?: Recht;
  /** Die Pflicht zum zweiten Faktor gilt, und diese Sitzung hat keinen: erst einrichten (server/zugang/zwei-faktor.ts) */
  zweiFaktorEinrichten?: boolean;
  /** Nur bei einem Programm mit API-Token */
  token?: { name: string; recht: "lesen" | "schreiben" };
}
