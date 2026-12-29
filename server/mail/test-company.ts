import { afterAll, afterEach, beforeEach, vi } from "vitest";
import type { CompanyMailboxes } from "../../shared/api/operations.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import { testApp } from "../test-app.ts";
import { type OpenImapMailbox, pollAllMailboxes } from "./polling.ts";
import { TEST_ADMIN, testGoogle, testGoogleUser, testKeyFile } from "./test-google.ts";
import { TEST_APP, testMicrosoft, testUser } from "./test-microsoft.ts";

/** Aufrufe der Routen, die für jeden Anbieter gleich sind; c.t und c.inhaber stehen erst im Test fest */
function companyRequests(c: { t: Awaited<ReturnType<typeof testApp>>; inhaber: string }, anbieter: string) {
  const zugang = `/api/firmenzugang?anbieter=${anbieter}`;
  const senden = (methode: string, pfad: string, body?: unknown, cookie = c.inhaber) =>
    c.t.anfrage(
      pfad,
      body === undefined
        ? { method: methode }
        : { method: methode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const laden = async () => (await (await senden("GET", zugang)).json()) as Serialized<CompanyMailboxes>;
  const postfach = async (adresse: string) => (await laden()).postfaecher.find((p) => p.adresse === adresse)!;
  return {
    senden,
    laden,
    postfach,
    verbinden: async (adresse: string, ordner: "alle" | string[] = ["posteingang", "gesendet"]) =>
      senden("POST", `/api/firmenpostfaecher/${(await postfach(adresse)).id}/verbinden`, { ordner }),
    abgleichen: () => senden("POST", `/api/firmenzugang/abgleichen?anbieter=${anbieter}`),
    anzahl: async (tabelle: "quellen" | "dokumente" | "mails" | "firmenzugaenge") =>
      (await c.t.sql`select count(*)::int as n from ${c.t.sql(tabelle)}`)[0]!.n,
  };
}

/** Räumt nach jedem describe die Apps weg, die seine Tests angelegt haben */
function cleanup() {
  const offen: { aufraeumen: () => Promise<unknown> }[] = [];
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    for (const a of offen) await a.aufraeumen();
  });
  return offen;
}

/**
 * Aufbau für Tests der Firmenpostfächer, einmal je describe: vor jedem Test eine frische App mit Inhaber und ein
 * nachgebautes Microsoft mit Anna, Bernd und Info. Die Felder erst im Test lesen
 */
export function companyTest() {
  const c = {} as {
    ms: ReturnType<typeof testMicrosoft>;
    t: Awaited<ReturnType<typeof testApp>>;
    inhaber: string;
  };
  const offen = cleanup();
  beforeEach(async () => {
    c.ms = testMicrosoft([testUser("anna", "Anna Ahorn"), testUser("bernd", "Bernd Birke"), testUser("info", "Info")]);
    for (const a of ["anna", "bernd", "info"]) c.ms.postfach(`${a}@firma.example`);
    c.t = await testApp({ openMailbox: c.ms.oeffnen, fetchRequest: c.ms.abfragen, mailboxCheckTimeoutMs: 2_000 });
    offen.push(c.t);
    c.inhaber = (await c.t.registrieren("chefin@example.org")).cookie;
  });
  const anfragen = companyRequests(c, "microsoft");
  return Object.assign(c, anfragen, {
    einrichten: (mehr: object = {}) =>
      anfragen.senden("PUT", "/api/firmenzugang", { ...TEST_APP, postfach: "anna@firma.example", ...mehr }),
    abrufen: () => pollAllMailboxes(c.t, c.t.schluessel, c.ms.oeffnen, { fetchRequest: c.ms.abfragen }),
  });
}

/** Dasselbe mit einem nachgebauten Google Workspace; über IMAP darf dabei nichts laufen */
export function googleCompanyTest() {
  const c = {} as {
    google: ReturnType<typeof testGoogle>;
    t: Awaited<ReturnType<typeof testApp>>;
    inhaber: string;
    /** Wartezeiten, die der Abruf eingelegt hätte */
    pausen: number[];
    /** Wie lange ein Abruf je Postfach höchstens läuft; 0: nach jeder Mail ist Schluss */
    abschnittMs: number | undefined;
  };
  const offen = cleanup();
  const oeffnen: OpenImapMailbox = async () => {
    throw new Error("Kein IMAP bei Google");
  };
  beforeEach(async () => {
    c.pausen = [];
    c.abschnittMs = undefined;
    c.google = testGoogle([
      testGoogleUser("anna", "Anna Ahorn"),
      testGoogleUser("bernd", "Bernd Birke"),
      testGoogleUser("info", "Info"),
    ]);
    for (const a of ["anna", "bernd", "info"]) c.google.postfach(`${a}@firma.example`);
    c.t = await testApp({ openMailbox: oeffnen, fetchRequest: c.google.abfragen, mailboxCheckTimeoutMs: 2_000 });
    offen.push(c.t);
    c.inhaber = (await c.t.registrieren("chefin@example.org")).cookie;
  });
  const anfragen = companyRequests(c, "google");
  const optionen = () => ({
    fetchRequest: c.google.abfragen,
    warten: async (ms: number) => void c.pausen.push(ms),
    abschnittMs: c.abschnittMs,
  });
  return Object.assign(c, anfragen, {
    optionen,
    einrichten: (mehr: object = {}) =>
      anfragen.senden("PUT", "/api/firmenzugang?anbieter=google", {
        schluessel: testKeyFile(),
        admin: TEST_ADMIN,
        postfach: "anna@firma.example",
        ...mehr,
      }),
    abrufen: () => pollAllMailboxes(c.t, c.t.schluessel, oeffnen, optionen()),
  });
}
