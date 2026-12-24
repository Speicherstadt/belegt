import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { softwarePasskey } from "../test-passkey.ts";
import { geheimnisAus, totpCode } from "../test-totp.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { hasSecondFactor, requiresTwoFactorSetup, signInMethodFromPath } from "./two-factor.ts";

describe("Anmeldeweg und Pflicht", () => {
  it("leitet den Anmeldeweg aus dem Aufruf ab, der die Sitzung anlegt", () => {
    expect(signInMethodFromPath("/sign-in/email")).toBe("passwort");
    expect(signInMethodFromPath("/sign-up/email")).toBe("passwort");
    expect(signInMethodFromPath("/two-factor/verify-totp")).toBe("zwei_faktor");
    expect(signInMethodFromPath("/two-factor/verify-backup-code")).toBe("zwei_faktor");
    expect(signInMethodFromPath("/passkey/verify-authentication")).toBe("passkey");
    expect(signInMethodFromPath("/callback/:id")).toBe("oidc");
    expect(signInMethodFromPath(undefined)).toBe("passwort");
  });

  it("verlangt die Einrichtung nur bei Pflicht für die Rolle und einer Sitzung ohne zweiten Faktor", () => {
    expect(requiresTwoFactorSetup(["mitarbeiter"], "mitarbeiter", "passwort")).toBe(true);
    expect(requiresTwoFactorSetup(["mitarbeiter"], "steuerberatung", "passwort")).toBe(false);
    // Über den OIDC-Anbieter ist der Anbieter für die Anmeldung zuständig
    expect(requiresTwoFactorSetup(["mitarbeiter"], "mitarbeiter", "oidc")).toBe(false);
    expect(hasSecondFactor("passkey")).toBe(true);
    expect(hasSecondFactor(null)).toBe(false);
  });
});

/** Die Cookies einer Antwort für die nächste Anfrage; abgelaufene (Max-Age=0) fallen weg */
function cookiesFrom(res: Response, previous = ""): string {
  const all = new Map(
    previous
      .split("; ")
      .filter(Boolean)
      .map((c) => [c.split("=")[0]!, c] as const),
  );
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const name = pair!.split("=")[0]!;
    if (/max-age=0/i.test(c) || pair!.endsWith("=")) all.delete(name);
    else all.set(name, pair!);
  }
  return [...all.values()].join("; ");
}

describe.skipIf(!testDatenbankUrl)("Zwei-Faktor-Anmeldung gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const PASSWORD = "ein-langes-passwort";

  const post = (pfad: string, body: unknown, cookie?: string) =>
    t.anfrage(
      pfad,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );

  const signIn = (email: string, password = PASSWORD) => post("/api/auth/sign-in/email", { email, password: password });

  /** Richtet TOTP für die Sitzung ein und bestätigt es; gibt Geheimnis, Backup-Codes und das neue Cookie zurück */
  async function setUpTotp(cookie: string) {
    const res = await post("/api/auth/two-factor/enable", { password: PASSWORD }, cookie);
    expect(res.status).toBe(200);
    const { totpURI, backupCodes } = (await res.json()) as { totpURI: string; backupCodes: string[] };
    const secret = geheimnisAus(totpURI);
    const confirmed = await post("/api/auth/two-factor/verify-totp", { code: totpCode(secret) }, cookie);
    expect(confirmed.status).toBe(200);
    return { secret, backupCodes, totpURI, cookie: cookiesFrom(confirmed, cookie) };
  }

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());
  afterEach(() => vi.useRealTimers());

  it("richtet TOTP mit Bestätigung ein; ein falscher Code bestätigt nichts", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "tom@example.org", { rolle: "steuerberatung" });
    const res = await post("/api/auth/two-factor/enable", { password: PASSWORD }, accessCookie);
    const { totpURI, backupCodes } = (await res.json()) as { totpURI: string; backupCodes: string[] };
    expect(totpURI).toMatch(/^otpauth:\/\/totp\/Belegt:tom%40example\.org\?/);
    expect(backupCodes).toHaveLength(10);
    // Noch nicht bestätigt: kein zweiter Faktor
    expect(await t.sql`select two_factor_enabled from "user" where email = 'tom@example.org'`).toEqual([
      { two_factor_enabled: false },
    ]);
    const code = totpCode(geheimnisAus(totpURI));
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    expect((await post("/api/auth/two-factor/verify-totp", { code: wrong }, accessCookie)).status).toBe(401);
    const confirmed = await post("/api/auth/two-factor/verify-totp", { code }, accessCookie);
    expect(confirmed.status).toBe(200);
    expect(await t.sql`select two_factor_enabled from "user" where email = 'tom@example.org'`).toEqual([
      { two_factor_enabled: true },
    ]);
    // Better Auth ersetzt dabei die Sitzung; die neue zählt als mit zweitem Faktor
    const renewed = cookiesFrom(confirmed, accessCookie);
    expect((await t.anfrage("/api/ich", {}, accessCookie)).status).toBe(401);
    // Den QR-Code erzeugt Belegt selbst
    const qr = await post("/api/konto/qr", { text: totpURI }, renewed);
    expect(qr.status).toBe(200);
    expect(((await qr.json()) as { pfad: string }).pfad).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect((await post("/api/konto/qr", { text: "https://example.org" }, renewed)).status).toBe(400);
  });

  it("verlangt nach dem Passwort den TOTP-Code zur richtigen Zeit", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "zeit@example.org", { rolle: "steuerberatung" });
    const { secret } = await setUpTotp(accessCookie);
    const now = new Date("2026-11-16T10:00:10Z").getTime();
    vi.useFakeTimers({ toFake: ["Date"], now });

    const firstStep = await signIn("zeit@example.org");
    expect(await firstStep.json()).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    const pending = cookiesFrom(firstStep);
    // Ohne zweiten Schritt keine Sitzung
    expect((await t.anfrage("/api/ich", {}, pending)).status).toBe(401);
    // Ein Code von vor zwei Minuten gilt nicht mehr
    const stale = await post("/api/auth/two-factor/verify-totp", { code: totpCode(secret, now - 120_000) }, pending);
    expect(stale.status).toBe(401);
    const ok = await post("/api/auth/two-factor/verify-totp", { code: totpCode(secret, now) }, pending);
    expect(ok.status).toBe(200);
    const session = cookiesFrom(ok, pending);
    expect(await (await t.anfrage("/api/ich", {}, session)).json()).toMatchObject({ email: "zeit@example.org" });
    const [s] = await t.sql`select s.anmeldeweg from session s join "user" u on u.id = s.user_id
      where u.email = 'zeit@example.org' order by s.created_at desc limit 1`;
    expect(s).toEqual({ anmeldeweg: "zwei_faktor" });
  });

  it("nimmt jeden Backup-Code genau einmal", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "backup@example.org", { rolle: "steuerberatung" });
    const { backupCodes } = await setUpTotp(accessCookie);
    const firstPending = cookiesFrom(await signIn("backup@example.org"));
    const first = await post("/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] }, firstPending);
    expect(first.status).toBe(200);
    expect((await t.anfrage("/api/ich", {}, cookiesFrom(first, firstPending))).status).toBe(200);
    const secondPending = cookiesFrom(await signIn("backup@example.org"));
    expect(
      (await post("/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] }, secondPending)).status,
    ).toBe(401);
    expect(
      (await post("/api/auth/two-factor/verify-backup-code", { code: backupCodes[1] }, secondPending)).status,
    ).toBe(200);
  });

  it("speichert TOTP-Geheimnis und Backup-Codes verschlüsselt und nie im Audit-Log", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "geheim@example.org", { rolle: "steuerberatung" });
    const { totpURI, backupCodes } = await setUpTotp(accessCookie);
    const base32 = new URL(totpURI).searchParams.get("secret")!;
    const [row] = await t.sql<{ secret: string; backup_codes: string }[]>`
      select f.secret, f.backup_codes from two_factor f join "user" u on u.id = f.user_id
       where u.email = 'geheim@example.org'`;
    const secret = geheimnisAus(totpURI).toString();
    for (const value of [row!.secret, row!.backup_codes]) {
      expect(value).not.toContain(secret);
      expect(value).not.toContain(base32);
      for (const code of backupCodes) expect(value).not.toContain(code);
    }
    const log = await t.sql<{ alt: unknown; neu: unknown }[]>`
      select old_value as alt, new_value as neu from audit_log where table_name = 'two_factor'`;
    expect(log.length).toBeGreaterThan(0);
    const text = JSON.stringify(log);
    expect(text).not.toContain('"secret"');
    expect(text).not.toContain('"backup_codes"');
    expect(text).not.toContain(row!.secret);
  });

  it("registriert einen Passkey, meldet damit an und lässt das Passwort allein dann nicht mehr gelten", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "pia@example.org", { rolle: "steuerberatung" });
    const passkey = softwarePasskey("http://localhost:3000");
    const reg = await t.anfrage("/api/auth/passkey/generate-register-options", {}, accessCookie);
    const registrationOptions = await reg.json();
    expect(registrationOptions.rp).toEqual({ name: "Belegt", id: "localhost" });
    const registrationCookie = cookiesFrom(reg, accessCookie);
    const registered = await post(
      "/api/auth/passkey/verify-registration",
      { response: passkey.registrieren(registrationOptions), name: "Laptop" },
      registrationCookie,
    );
    expect(registered.status).toBe(200);
    expect(await (await t.anfrage("/api/konto", {}, accessCookie)).json()).toMatchObject({
      totp: false,
      passkeys: [{ name: "Laptop" }],
    });

    // Mit Passkey anmelden, ohne Sitzung
    const auth = await t.anfrage("/api/auth/passkey/generate-authenticate-options");
    const authOptions = await auth.json();
    const signedIn = await post(
      "/api/auth/passkey/verify-authentication",
      { response: passkey.anmelden(authOptions) },
      cookiesFrom(auth),
    );
    expect(signedIn.status).toBe(200);
    expect((await t.anfrage("/api/ich", {}, cookiesFrom(signedIn, cookiesFrom(auth)))).status).toBe(200);
    const [s] = await t.sql`select s.anmeldeweg from session s join "user" u on u.id = s.user_id
      where u.email = 'pia@example.org' order by s.created_at desc limit 1`;
    expect(s).toEqual({ anmeldeweg: "passkey" });

    // Passwort allein: abgelehnt, keine Sitzung
    const passwordOnly = await signIn("pia@example.org");
    expect(passwordOnly.status).toBe(403);
    expect((await t.anfrage("/api/ich", {}, cookiesFrom(passwordOnly))).status).toBe(401);
    // Ein falsches Passwort verrät nicht, dass der Zugang Passkeys hat
    expect((await signIn("pia@example.org", "falsches-passwort-123")).status).toBe(401);
  });

  it("erzwingt bei Pflicht die Einrichtung, bevor der Zugang etwas anderes aufruft", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "mia@example.org", {
      rolle: "mitarbeiter",
      recht: "lesen",
      sichtbereich: {},
    });
    // Nur der Inhaber legt die Pflicht fest
    const refused = await t.anfrage(
      "/api/zwei-faktor",
      { method: "PUT", headers: { "content-type": "application/json" }, body: '{"rollen":["mitarbeiter"]}' },
      accessCookie,
    );
    expect(refused.status).toBe(403);
    const updated = await t.anfrage(
      "/api/zwei-faktor",
      { method: "PUT", headers: { "content-type": "application/json" }, body: '{"rollen":["mitarbeiter"]}' },
      owner,
    );
    expect(await updated.json()).toEqual({ pflicht: ["mitarbeiter"] });
    expect(
      await t.sql`select actor from audit_log where table_name = 'anmeldung_einstellungen'
      order by seq desc limit 1`,
    ).toEqual([{ actor: "nutzer:anna@example.org" }]);

    const res = await t.anfrage("/api/dokumente", {}, accessCookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ zweiFaktorEinrichten: true });
    expect(await (await t.anfrage("/api/ich", {}, accessCookie)).json()).toMatchObject({ zweiFaktorEinrichten: true });
    expect(await (await t.anfrage("/api/konto", {}, accessCookie)).json()).toMatchObject({
      pflicht: true,
      einrichten: true,
    });
    // Der Inhaber ist nicht betroffen
    expect((await t.anfrage("/api/dokumente", {}, owner)).status).toBe(200);

    const { cookie } = await setUpTotp(accessCookie);
    expect((await t.anfrage("/api/dokumente", {}, cookie)).status).toBe(200);
    expect(await (await t.anfrage("/api/ich", {}, cookie)).json()).not.toHaveProperty("zweiFaktorEinrichten");
    // Die Verfahrensdokumentation nennt Pflicht und zweiten Faktor je Zugang
    const documentation = JSON.stringify(await (await t.anfrage("/api/verfahrensdoku", {}, owner)).json());
    expect(documentation).toContain("Ein zweiter Faktor ist Pflicht für: Mitarbeiter");
    expect(documentation).toMatch(/mia@example\.org: Mitarbeiter, [^"]*, zweiter Faktor: TOTP"/);

    await t.anfrage(
      "/api/zwei-faktor",
      { method: "PUT", headers: { "content-type": "application/json" }, body: '{"rollen":[]}' },
      owner,
    );
  });

  it("setzt als Inhaber den zweiten Faktor eines anderen Zugangs zurück, mit Audit, nie den eigenen", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "verlust@example.org", { rolle: "steuerberatung" });
    const { cookie } = await setUpTotp(accessCookie);
    const [{ id }] = (await t.sql`select id from "user" where email = 'verlust@example.org'`) as unknown as [
      { id: string },
    ];
    const list = (await (await t.anfrage("/api/zugaenge", {}, owner)).json()) as {
      zugaenge: { email: string; zweiFaktor: { totp: boolean } }[];
    };
    expect(list.zugaenge.find((entry) => entry.email === "verlust@example.org")?.zweiFaktor).toEqual({
      totp: true,
      passkeys: 0,
    });
    // Andere Rollen dürfen das nicht
    expect((await post(`/api/zugaenge/${id}/zwei-faktor-zuruecksetzen`, {}, cookie)).status).toBe(403);
    const [{ id: ownId }] = (await t.sql`select id from "user" where role = 'inhaber'`) as unknown as [{ id: string }];
    expect((await post(`/api/zugaenge/${ownId}/zwei-faktor-zuruecksetzen`, {}, owner)).status).toBe(400);

    expect((await post(`/api/zugaenge/${id}/zwei-faktor-zuruecksetzen`, {}, owner)).status).toBe(200);
    expect(await t.sql`select 1 from two_factor where user_id = ${id}`).toHaveLength(0);
    // Seine Sitzungen enden
    expect((await t.anfrage("/api/ich", {}, cookie)).status).toBe(401);
    const log = await t.sql`select actor, action from audit_log
      where table_name = 'two_factor' and row_id = (select row_id from audit_log where table_name = 'two_factor'
        and new_value->>'user_id' = ${id} limit 1) order by seq`;
    expect(log.at(-1)).toEqual({ actor: "nutzer:anna@example.org", action: "DELETE" });
    // Danach meldet er sich wieder nur mit dem Passwort an
    expect(await (await signIn("verlust@example.org")).json()).not.toHaveProperty("twoFactorRedirect");
  });
});

describe.skipIf(!testDatenbankUrl)("Grenzen für den zweiten Schritt", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp({ begrenzen: true, clientIp: () => "203.0.113.7" });
  });
  afterAll(() => t?.aufraeumen());

  it("lehnt falsche Codes ab und begrenzt die Versuche", async () => {
    const owner = (await t.registrieren("anna@example.org")).cookie;
    const post = (pfad: string, body: unknown, cookie?: string) =>
      t.anfrage(
        pfad,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        cookie,
      );
    const { totpURI } = (await (
      await post("/api/auth/two-factor/enable", { password: "ein-langes-passwort" }, owner)
    ).json()) as { totpURI: string };
    const secret = geheimnisAus(totpURI);
    expect((await post("/api/auth/two-factor/verify-totp", { code: totpCode(secret) }, owner)).status).toBe(200);
    const signInResponse = await post("/api/auth/sign-in/email", {
      email: "anna@example.org",
      password: "ein-langes-passwort",
    });
    const pending = cookiesFrom(signInResponse);
    const correct = totpCode(secret);
    const wrong = String((Number(correct) + 500_000) % 1_000_000).padStart(6, "0");
    const status: number[] = [];
    for (let i = 0; i < 6; i++)
      status.push((await post("/api/auth/two-factor/verify-totp", { code: wrong }, pending)).status);
    expect(status[0]).toBe(401);
    expect(status).toContain(429);
    // Auch der richtige Code hilft dann nicht sofort weiter
    expect((await post("/api/auth/two-factor/verify-totp", { code: correct }, pending)).status).not.toBe(200);
  });
});
