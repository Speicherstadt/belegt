import { describe, expect, it } from "vitest";
import { createUserQueues } from "./user-queues.ts";

/** Ein Auftrag, der erst endet, wenn der Test es sagt */
function deferredJob<T>() {
  const state = { started: false };
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const work = () => {
    state.started = true;
    return promise;
  };
  return { work, state, resolve, reject };
}

describe("Reihen je Person vor dem Leser für PDFs", () => {
  it("gibt den Platz eines fertigen Auftrags wieder frei, auch den eines gescheiterten", async () => {
    const queues = createUserQueues(2);
    const first = deferredJob<string>();
    const second = deferredJob<string>();
    const a = queues.enqueue("anna", first.work);
    const b = queues.enqueue("anna", second.work);
    // Zwei sind offen: Der dritte wird abgelehnt, der einer anderen Person nicht
    expect(queues.enqueue("anna", async () => "zu viel")).toBeNull();
    await expect(queues.enqueue("bert", async () => "bert")).resolves.toBe("bert");

    first.resolve("eins");
    await expect(a).resolves.toBe("eins");
    second.reject(new Error("Speicher nicht erreichbar"));
    await expect(b).rejects.toThrow("Speicher nicht erreichbar");

    // Beide Plätze sind wieder frei: zwei neue Aufträge kommen an, erst der dritte nicht
    const c = queues.enqueue("anna", async () => "drei");
    const d = queues.enqueue("anna", async () => "vier");
    expect(queues.enqueue("anna", async () => "zu viel")).toBeNull();
    await expect(c).resolves.toBe("drei");
    await expect(d).resolves.toBe("vier");
  });

  it("ein Auftrag, der scheitert, hält die Aufträge der Person dahinter nicht an", async () => {
    const queues = createUserQueues(10);
    const failing = deferredJob<string>();
    const next = deferredJob<string>();
    const a = queues.enqueue("anna", failing.work);
    const b = queues.enqueue("anna", next.work);
    // Einer nach dem anderen: Der zweite beginnt erst, wenn der erste zu Ende ist
    await Promise.resolve();
    expect([failing.state.started, next.state.started]).toEqual([true, false]);

    failing.reject(new Error("Datenbank nicht erreichbar"));
    await expect(a).rejects.toThrow("Datenbank nicht erreichbar");
    next.resolve("kommt an");
    await expect(b).resolves.toBe("kommt an");
    // Auch was später eingereiht wird, läuft
    await expect(queues.enqueue("anna", async () => "später")).resolves.toBe("später");
  });
});
