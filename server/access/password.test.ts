import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { createEmergencyPasswordLink } from "./emergency-password.ts";

describe.skipIf(!testDatenbankUrl)("Passwort vergessen gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const OLD_PASSWORD = "ein-langes-passwort";
  const NEW_PASSWORD = "ein-ganz-neues-passwort";
  const foreignRole = `belegt_passworttest_${process.pid}`;

  const post = (path: string, body: unknown, cookie?: string) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const signIn = (email: string, password: string) => post("/api/auth/sign-in/email", { email, password: password });
  const userIdOf = async (email: string) =>
    ((await t.sql`select id from "user" where email = ${email}`) as unknown as [{ id: string }])[0].id;
  const createLinkFor = async (email: string, cookie = owner) => {
    const res = await post(`/api/zugaenge/${await userIdOf(email)}/passwort-zuruecksetzen`, {}, cookie);
    return { res, path: ((await res.json()) as { pfad?: string }).pfad };
  };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(async () => {
    await t?.sql.unsafe(`drop owned by "${foreignRole}"`).catch(() => {});
    await t?.sql.unsafe(`drop role if exists "${foreignRole}"`).catch(() => {});
    await t?.aufraeumen();
  });

  it("setzt das Passwort mit dem Link neu, einmal, und beendet die Sitzungen", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "tom@example.org", { rolle: "steuerberatung" });
    const { res, path } = await createLinkFor("tom@example.org");
    expect(res.status).toBe(200);
    expect(path).toMatch(/^\/passwort\/[A-Za-z0-9_-]{40,}$/);
    const token = path!.split("/").pop()!;

    // Zu kurz: Link bleibt gültig
    expect((await post(`/api/passwort/${token}`, { passwort: "kurz" })).status).toBe(400);
    expect((await post(`/api/passwort/${token}`, { passwort: NEW_PASSWORD })).status).toBe(200);

    expect((await t.anfrage("/api/ich", {}, accessCookie)).status).toBe(401);
    expect((await signIn("tom@example.org", OLD_PASSWORD)).status).toBe(401);
    expect((await signIn("tom@example.org", NEW_PASSWORD)).status).toBe(200);
    // Ein zweites Mal geht der Link nicht
    expect((await post(`/api/passwort/${token}`, { passwort: "noch-ein-passwort-1" })).status).toBe(404);
    expect((await signIn("tom@example.org", NEW_PASSWORD)).status).toBe(200);

    // Audit mit Akteuren, ohne Token und ohne Hashes
    const actors = await t.sql`select distinct actor, table_name from audit_log
      where table_name in ('passwort_links', 'account') and actor like 'nutzer:anna%' or actor = 'system:passwort-link'`;
    expect(actors.map((a) => `${a.table_name}:${a.actor}`)).toEqual(
      expect.arrayContaining(["passwort_links:nutzer:anna@example.org", "account:system:passwort-link"]),
    );
    const everything =
      JSON.stringify(await t.sql`select * from audit_log`) + JSON.stringify(await t.sql`select * from passwort_links`);
    expect(everything).not.toContain(token);
    const [{ hash }] = (await t.sql`select token_hash as hash from passwort_links`) as unknown as [{ hash: string }];
    expect(
      JSON.stringify(await t.sql`select new_value, old_value from audit_log where table_name = 'passwort_links'`),
    ).not.toContain(hash);
  });

  it("macht den älteren Link ungültig, wenn ein neuer entsteht, und lässt abgelaufene nicht zu", async () => {
    await zugangAnlegen(t, owner, "alt@example.org", { rolle: "steuerberatung" });
    const firstToken = (await createLinkFor("alt@example.org")).path!.split("/").pop()!;
    const secondToken = (await createLinkFor("alt@example.org")).path!.split("/").pop()!;
    expect((await post(`/api/passwort/${firstToken}`, { passwort: NEW_PASSWORD })).status).toBe(404);

    await t.sql`update passwort_links set gueltig_bis = now() - interval '1 minute'`;
    expect((await post(`/api/passwort/${secondToken}`, { passwort: NEW_PASSWORD })).status).toBe(404);
    expect((await signIn("alt@example.org", OLD_PASSWORD)).status).toBe(200);
  });

  it("lässt den zweiten Faktor unberührt", async () => {
    await zugangAnlegen(t, owner, "faktor@example.org", { rolle: "steuerberatung" });
    await t.sql`update "user" set two_factor_enabled = true where email = 'faktor@example.org'`;
    const token = (await createLinkFor("faktor@example.org")).path!.split("/").pop()!;
    expect((await post(`/api/passwort/${token}`, { passwort: NEW_PASSWORD })).status).toBe(200);
    expect(await t.sql`select two_factor_enabled from "user" where email = 'faktor@example.org'`).toEqual([
      { two_factor_enabled: true },
    ]);
  });

  it("verlangt den Inhaber mit Sitzung, nie den eigenen Zugang, und kennt die ID", async () => {
    const accessCookie = await zugangAnlegen(t, owner, "mia@example.org", { rolle: "steuerberatung" });
    const annaId = await userIdOf("anna@example.org");
    expect((await createLinkFor("anna@example.org", accessCookie)).res.status).toBe(403);
    expect((await post(`/api/zugaenge/${annaId}/passwort-zuruecksetzen`, {}, owner)).status).toBe(400);
    expect((await post(`/api/zugaenge/unbekannt/passwort-zuruecksetzen`, {}, owner)).status).toBe(404);
    // Ein entzogener Zugang bekommt keinen Link
    await post(`/api/zugaenge/${await userIdOf("mia@example.org")}/entziehen`, {}, owner);
    expect((await createLinkFor("mia@example.org")).res.status).toBe(404);
  });

  it("bedient keinen entzogenen Zugang: Entziehen löscht offene Links, das Passwort bleibt", async () => {
    await zugangAnlegen(t, owner, "weg@example.org", { rolle: "steuerberatung" });
    const id = await userIdOf("weg@example.org");
    const token = (await createLinkFor("weg@example.org")).path!.split("/").pop()!;
    await post(`/api/zugaenge/${id}/entziehen`, {}, owner);
    expect(await t.sql`select 1 from passwort_links where user_id = ${id}`).toHaveLength(0);
    expect((await post(`/api/passwort/${token}`, { passwort: NEW_PASSWORD })).status).toBe(404);

    // Auch ein Link, den das Löschen nicht erwischt hätte, bedient keinen entzogenen Zugang
    await t.sql`update "user" set entzogen_am = null where id = ${id}`;
    const lateToken = (await createLinkFor("weg@example.org")).path!.split("/").pop()!;
    await t.sql`update "user" set entzogen_am = now() where id = ${id}`;
    const [before] = await t.sql`select password from account where user_id = ${id}`;
    expect((await post(`/api/passwort/${lateToken}`, { passwort: NEW_PASSWORD })).status).toBe(404);
    expect(await t.sql`select password from account where user_id = ${id}`).toEqual([before]);
  });

  it("antwortet ohne Konto mit Passwort mit 404, nicht mit 500, und stellt dafür keinen Link aus", async () => {
    await zugangAnlegen(t, owner, "ohne@example.org", { rolle: "steuerberatung" });
    const token = (await createLinkFor("ohne@example.org")).path!.split("/").pop()!;
    await t.sql`update account set provider_id = 'oidc' where user_id = ${await userIdOf("ohne@example.org")}`;
    const res = await post(`/api/passwort/${token}`, { passwort: NEW_PASSWORD });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { fehler: string }).fehler).toMatch(/Link/);
    // Nur über den OIDC-Anbieter: kein Link
    expect((await createLinkFor("ohne@example.org")).res.status).toBe(404);
    const list = (await (await t.anfrage("/api/zugaenge", {}, owner)).json()) as {
      zugaenge: { email: string; passwort: boolean }[];
    };
    expect(list.zugaenge.find((entry) => entry.email === "ohne@example.org")?.passwort).toBe(false);
    expect(list.zugaenge.find((entry) => entry.email === "anna@example.org")?.passwort).toBe(true);
  });

  it("löst bei zwei gleichzeitigen Aufrufen den Link genau einmal ein", async () => {
    await zugangAnlegen(t, owner, "doppelt@example.org", { rolle: "steuerberatung" });
    const token = (await createLinkFor("doppelt@example.org")).path!.split("/").pop()!;
    const responses = await Promise.all([
      post(`/api/passwort/${token}`, { passwort: NEW_PASSWORD }),
      post(`/api/passwort/${token}`, { passwort: "zweites-neues-passwort" }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
  });

  it("Notfall: gibt den Link nur dem Eigentümer, für den Inhaber, mit system:notfall", async () => {
    await t.sql.unsafe(
      `create role "${foreignRole}" login password 'notfall-test' nosuperuser nocreatedb nocreaterole`,
    );
    await t.sql.unsafe(`grant select, insert, update, delete on all tables in schema public to "${foreignRole}"`);
    const url = new URL(testDatenbankUrl!);
    url.username = foreignRole;
    url.password = "notfall-test";
    const app = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await expect(createEmergencyPasswordLink(app, "anna@example.org", "http://localhost:3000")).rejects.toThrow(
      /Eigentümer/,
    );
    await app.end();
    await expect(createEmergencyPasswordLink(t.sql, "niemand@example.org", "http://localhost:3000")).rejects.toThrow(
      /Kein Zugang/,
    );

    const link = await createEmergencyPasswordLink(t.sql, "Anna@example.org", "http://localhost:3000");
    expect(link).toMatch(/^http:\/\/localhost:3000\/passwort\/[A-Za-z0-9_-]{40,}$/);
    expect((await post(`/api/passwort/${link.split("/").pop()}`, { passwort: NEW_PASSWORD })).status).toBe(200);
    expect((await t.anfrage("/api/ich", {}, owner)).status).toBe(401);
    expect((await signIn("anna@example.org", NEW_PASSWORD)).status).toBe(200);
    expect(
      await t.sql`select distinct actor from audit_log where table_name = 'passwort_links' and action = 'INSERT' and actor = 'system:notfall'`,
    ).toEqual([{ actor: "system:notfall" }]);
  });
});
