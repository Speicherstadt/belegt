import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChainCheck } from "../../shared/api/operations.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { CHAIN_CHECK_LOCK, checkChain, isChainCheckDue, latestChainCheck } from "./chain.ts";

describe("pruefungFaellig", () => {
  const run = (geprueftAm: string) => ({ geprueftAm }) as ChainCheck;
  it("ist vor dem ersten Lauf und nach einem Tag fällig, sonst nicht", () => {
    const now = new Date("2026-11-16T12:00:00Z");
    expect(isChainCheckDue(null, now)).toBe(true);
    expect(isChainCheckDue(run("2026-11-15T13:00:00Z"), now)).toBe(false);
    expect(isChainCheckDue(run("2026-11-15T12:00:00Z"), now)).toBe(true);
  });
});

describe.skipIf(!testDatenbankUrl)("Gespeicherte Prüfung der Kette gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    taxAdvisor = await zugangAnlegen(t, owner, "kanzlei@example.org", { rolle: "steuerberatung" });
  });
  afterAll(() => t?.aufraeumen());

  it("speichert Zeitpunkt, Ergebnis und Zahl der Einträge; die Startseite liest den letzten Lauf", async () => {
    expect(await (await t.anfrage("/api/kette", {}, taxAdvisor)).json()).toEqual({ lauf: null, zeitstempel: null });
    const run = (await checkChain(t.db, "system:worker"))!;
    expect(run).toMatchObject({ ok: true, befunde: 0, befundListe: [], ausgeloestVon: "system:worker" });
    expect(run.eintraege).toBeGreaterThan(0);
    expect((await (await t.anfrage("/api/kette", {}, taxAdvisor)).json()).lauf).toEqual(run);
  });

  it("prüft auf Knopfdruck nur für den Inhaber", async () => {
    expect((await t.anfrage("/api/kette/pruefen", { method: "POST" }, taxAdvisor)).status).toBe(403);
    const res = await t.anfrage("/api/kette/pruefen", { method: "POST" }, owner);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ok: true, ausgeloestVon: "nutzer:anna@example.org" });
    expect(await latestChainCheck(t.db)).toMatchObject({ ausgeloestVon: "nutzer:anna@example.org" });
  });

  it("startet keinen zweiten Lauf, solange einer prüft; der Knopf hört es mit 409", async () => {
    const zahl = async () => (await t.sql`select count(*)::int as n from kettenpruefungen`)[0]!.n as number;
    const before = await zahl();
    // Ein Lauf in einem anderen Prozess hält die Sperre
    const anderer = await t.sql.reserve();
    await anderer`select pg_advisory_lock(hashtextextended(${CHAIN_CHECK_LOCK}, 0))`;
    try {
      const antworten = await Promise.all(
        Array.from({ length: 5 }, () => t.anfrage("/api/kette/pruefen", { method: "POST" }, owner)),
      );
      expect(antworten.map((r) => r.status)).toEqual([409, 409, 409, 409, 409]);
      expect(await checkChain(t.db, "system:worker", { dueAt: new Date(Date.now() + 25 * 3_600_000) })).toBeNull();
      expect(await zahl()).toBe(before);
    } finally {
      await anderer`select pg_advisory_unlock(hashtextextended(${CHAIN_CHECK_LOCK}, 0))`;
      anderer.release();
    }
    expect((await t.anfrage("/api/kette/pruefen", { method: "POST" }, owner)).status).toBe(201);
    expect(await zahl()).toBe(before + 1);
  });

  it("prüft im Worker nur, wenn der letzte Lauf fällig ist", async () => {
    expect(await checkChain(t.db, "system:worker", { dueAt: new Date() })).toBeNull();
    const spaeter = new Date(Date.now() + 25 * 3_600_000);
    expect(await checkChain(t.db, "system:worker", { dueAt: spaeter })).toMatchObject({ ok: true });
  });

  it("hält einen Befund fest, und der Lauf lässt sich weder ändern noch löschen", async () => {
    // Eine Zeile an den Triggern vorbei geändert (braucht einen Superuser)
    const [d] = await t.sql`select id from dokumente limit 1`;
    if (!d) {
      const form = new FormData();
      form.append("datei", new File([new TextEncoder().encode("%PDF-1.7\n% x\n")], "x.pdf"));
      await t.anfrage("/api/dokumente", { method: "POST", body: form }, owner);
    }
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update dokumente set dateiname = 'gefaelscht.pdf'`;
    });
    const run = (await checkChain(t.db, "system:worker"))!;
    expect(run.ok).toBe(false);
    expect(run.befunde).toBeGreaterThan(0);
    expect(run.befundListe[0]).toMatchObject({ tabelle: "dokumente" });
    await expect(t.sql`update kettenpruefungen set ok = true, befunde = 0`).rejects.toThrow();
    await expect(t.sql`delete from kettenpruefungen`).rejects.toThrow();
    const [protokoll] = await t.sql`select count(*)::int as n from audit_log where table_name = 'kettenpruefungen'`;
    expect(protokoll?.n).toBe(5);
  });
});
