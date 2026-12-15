import { describe, expect, it } from "vitest";
import { reihenJePerson } from "./reihe.ts";

/** Ein Auftrag, der erst endet, wenn der Test es sagt */
function offenerAuftrag<T>() {
  const zustand = { gestartet: false };
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const arbeit = () => {
    zustand.gestartet = true;
    return promise;
  };
  return { arbeit, zustand, resolve, reject };
}

describe("Reihen je Person vor dem Leser für PDFs", () => {
  it("gibt den Platz eines fertigen Auftrags wieder frei, auch den eines gescheiterten", async () => {
    const reihen = reihenJePerson(2);
    const erster = offenerAuftrag<string>();
    const zweiter = offenerAuftrag<string>();
    const a = reihen.einreihen("anna", erster.arbeit);
    const b = reihen.einreihen("anna", zweiter.arbeit);
    // Zwei sind offen: Der dritte wird abgelehnt, der einer anderen Person nicht
    expect(reihen.einreihen("anna", async () => "zu viel")).toBeNull();
    await expect(reihen.einreihen("bert", async () => "bert")).resolves.toBe("bert");

    erster.resolve("eins");
    await expect(a).resolves.toBe("eins");
    zweiter.reject(new Error("Speicher nicht erreichbar"));
    await expect(b).rejects.toThrow("Speicher nicht erreichbar");

    // Beide Plätze sind wieder frei: zwei neue Aufträge kommen an, erst der dritte nicht
    const c = reihen.einreihen("anna", async () => "drei");
    const d = reihen.einreihen("anna", async () => "vier");
    expect(reihen.einreihen("anna", async () => "zu viel")).toBeNull();
    await expect(c).resolves.toBe("drei");
    await expect(d).resolves.toBe("vier");
  });

  it("ein Auftrag, der scheitert, hält die Aufträge der Person dahinter nicht an", async () => {
    const reihen = reihenJePerson(10);
    const kaputt = offenerAuftrag<string>();
    const danach = offenerAuftrag<string>();
    const a = reihen.einreihen("anna", kaputt.arbeit);
    const b = reihen.einreihen("anna", danach.arbeit);
    // Einer nach dem anderen: Der zweite beginnt erst, wenn der erste zu Ende ist
    await Promise.resolve();
    expect([kaputt.zustand.gestartet, danach.zustand.gestartet]).toEqual([true, false]);

    kaputt.reject(new Error("Datenbank nicht erreichbar"));
    await expect(a).rejects.toThrow("Datenbank nicht erreichbar");
    danach.resolve("kommt an");
    await expect(b).resolves.toBe("kommt an");
    // Auch was später eingereiht wird, läuft
    await expect(reihen.einreihen("anna", async () => "später")).resolves.toBe("später");
  });
});
