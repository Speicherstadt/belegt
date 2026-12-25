import { afterAll, afterEach, beforeEach, vi } from "vitest";
import type { CompanyMailboxes } from "../../shared/api/operations.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import { testApp } from "../test-app.ts";
import { alleAbrufen } from "./abruf.ts";
import { TEST_APP, testMicrosoft, testUser } from "./test-microsoft.ts";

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
  const offen: (typeof c.t)[] = [];
  beforeEach(async () => {
    c.ms = testMicrosoft([testUser("anna", "Anna Ahorn"), testUser("bernd", "Bernd Birke"), testUser("info", "Info")]);
    for (const a of ["anna", "bernd", "info"]) c.ms.postfach(`${a}@firma.example`);
    c.t = await testApp({ oeffnen: c.ms.oeffnen, abfragen: c.ms.abfragen, pruefZeitMs: 2_000 });
    offen.push(c.t);
    c.inhaber = (await c.t.registrieren("chefin@example.org")).cookie;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    for (const a of offen) await a.aufraeumen();
  });

  const senden = (methode: string, pfad: string, body?: unknown, cookie = c.inhaber) =>
    c.t.anfrage(
      pfad,
      body === undefined
        ? { method: methode }
        : { method: methode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      cookie,
    );
  const laden = async () => (await (await senden("GET", "/api/firmenzugang")).json()) as Serialized<CompanyMailboxes>;
  const postfach = async (adresse: string) => (await laden()).postfaecher.find((p) => p.adresse === adresse)!;
  return Object.assign(c, {
    senden,
    laden,
    postfach,
    einrichten: (mehr: object = {}) =>
      senden("PUT", "/api/firmenzugang", { ...TEST_APP, postfach: "anna@firma.example", ...mehr }),
    verbinden: async (adresse: string, ordner: "alle" | string[] = ["posteingang", "gesendet"]) =>
      senden("POST", `/api/firmenpostfaecher/${(await postfach(adresse)).id}/verbinden`, { ordner }),
    abgleichen: () => senden("POST", "/api/firmenzugang/abgleichen"),
    abrufen: () => alleAbrufen(c.t, c.t.schluessel, c.ms.oeffnen, { abfragen: c.ms.abfragen }),
    anzahl: async (tabelle: "quellen" | "dokumente" | "mails" | "firmenzugaenge") =>
      (await c.t.sql`select count(*)::int as n from ${c.t.sql(tabelle)}`)[0]!.n,
  });
}
