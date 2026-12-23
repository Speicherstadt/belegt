import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { expect, vi } from "vitest";
import { createApp } from "./app.ts";
import { createAuth, type OidcConfig } from "./auth.ts";
import type { AppEnvironment } from "./http/common.ts";
import { testDatenbank } from "./test-db.ts";

const BASIS = "http://localhost:3000";
export const EINRICHTUNGSCODE = "test-einrichtungscode";

/** App mit echter Anmeldung, eigener Testdatenbank und eigenem Speicher; für Tests gegen Postgres */
export async function testApp({
  begrenzen = false,
  openMailbox: oeffnen,
  mailboxCheckTimeoutMs: pruefZeitMs,
  oauth,
  fetchRequest: abfragen,
  oidc,
  embedOrigin,
  openWith: oeffnenMit,
  importDirectory: importOrdner,
  objectLock: objektsperre,
  clientIp,
  mail,
  pdfReader: pdfLeser,
  ohneSchluessel = false,
}: Pick<
  AppEnvironment,
  | "openMailbox"
  | "mailboxCheckTimeoutMs"
  | "oauth"
  | "fetchRequest"
  | "embedOrigin"
  | "openWith"
  | "importDirectory"
  | "objectLock"
  | "clientIp"
  | "mail"
  | "pdfReader"
> & {
  begrenzen?: boolean;
  oidc?: OidcConfig;
  /** Wie ein Server ohne BELEGT_SCHLUESSEL */
  ohneSchluessel?: boolean;
} = {}) {
  const sql: postgres.Sql = await testDatenbank();
  const verzeichnis = await mkdtemp(join(tmpdir(), "belegt-test-"));
  const db = drizzle(sql);
  const speicher = dateispeicher({ verzeichnis: () => verzeichnis });
  const auth = createAuth({
    db,
    secret: "x".repeat(32),
    baseURL: BASIS,
    setupCode: EINRICHTUNGSCODE,
    rateLimit: begrenzen,
    oidc,
  });
  const schluessel = randomBytes(32);
  const app = createApp({
    db,
    speicher,
    auth,
    encryptionKey: ohneSchluessel ? undefined : schluessel,
    openMailbox: oeffnen,
    mailboxCheckTimeoutMs: pruefZeitMs,
    openWith: oeffnenMit,
    oauth,
    fetchRequest: abfragen,
    oidcName: oidc?.name,
    embedOrigin,
    importDirectory: importOrdner,
    objectLock: objektsperre,
    clientIp,
    mail,
    pdfReader: pdfLeser,
    storageDirectory: verzeichnis,
  });

  /** Anfrage wie aus dem Browser, mit Origin für die CSRF-Prüfung von Better Auth */
  const anfrage = (pfad: string, init: RequestInit = {}, cookie?: string) =>
    app.request(`${BASIS}${pfad}`, {
      ...init,
      headers: {
        origin: BASIS,
        ...(cookie ? { cookie } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  /** Registriert ein Konto (mit Einrichtungscode oder Einladung) und gibt das Cookie der Sitzung zurück */
  async function registrieren(
    email: string,
    passwort = "ein-langes-passwort",
    kopf: Record<string, string> = { "x-belegt-einrichtungscode": EINRICHTUNGSCODE },
  ) {
    const res = await anfrage("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", ...kopf },
      body: JSON.stringify({ email, password: passwort, name: email }),
    });
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return { res, cookie };
  }

  /**
   * Wartet, bis der erste Abruf eines Postfachs (ohne id: aller) durch ist; er startet beim Anlegen von selbst. Die
   * Vorgabe von vi.waitFor (1 s) reichte neben den anderen Tests in der CI nicht immer. Die Grenze liegt knapp unter der
   * Vorgabe für einen Test (5 s), damit diese Meldung kommt statt eines Timeouts; ein fertiger Abruf endet sofort
   */
  const abrufeAbwarten = (id?: string) =>
    vi.waitFor(
      async () =>
        expect(
          (
            await sql`select count(*)::int as n from quellen where letzter_abruf is null and (${id ?? null}::uuid is null or id = ${id ?? null})`
          )[0]!.n,
        ).toBe(0),
      { timeout: 4_500 },
    );

  async function aufraeumen() {
    await sql.end();
    await rm(verzeichnis, { recursive: true, force: true });
  }

  return { sql, db, speicher, schluessel, app, anfrage, registrieren, abrufeAbwarten, aufraeumen };
}
