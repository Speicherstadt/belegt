import { afterEach, expect, it, vi } from "vitest";
import type { Datenbank } from "../db/client.ts";
import { type Befund, pruefen } from "../dokumente/dokumente.ts";
import { sharedCheck } from "./shared-check.ts";

vi.mock("../dokumente/dokumente.ts", () => ({ pruefen: vi.fn() }));

/** Läufe, die der Test selbst beendet, in der Reihenfolge ihres Beginns */
function controlledRuns() {
  const runs: ReturnType<typeof Promise.withResolvers<Befund[]>>[] = [];
  vi.mocked(pruefen).mockImplementation(() => {
    const run = Promise.withResolvers<Befund[]>();
    runs.push(run);
    return run.promise;
  });
  return runs;
}
const finding = (befund: string): Befund => ({ art: "kette", tabelle: "audit_log", zeile: null, seq: 1, befund });
const settle = () => new Promise((r) => setTimeout(r));
afterEach(() => vi.mocked(pruefen).mockReset());

it("wer während eines Laufs fragt, bekommt gemeinsam den nächsten, nie das Ergebnis des laufenden", async () => {
  const runs = controlledRuns();
  const db = {} as Datenbank;
  const first = sharedCheck(db);
  await settle();
  const later = [sharedCheck(db), sharedCheck(db), sharedCheck(db)];
  await settle();
  expect(runs).toHaveLength(1);
  runs[0]!.resolve([]);
  expect(await first).toEqual([]);
  await settle();
  expect(runs).toHaveLength(2);
  runs[1]!.resolve([finding("neu")]);
  expect(await Promise.all(later)).toEqual([[finding("neu")], [finding("neu")], [finding("neu")]]);
});

it("jede spätere Anfrage prüft neu, auch nach einem Fehler; der Fehler kommt an", async () => {
  const runs = controlledRuns();
  const db = {} as Datenbank;
  const failed = sharedCheck(db);
  await settle();
  const next = sharedCheck(db);
  runs[0]!.reject(new Error("Datenbank weg"));
  await expect(failed).rejects.toThrow("Datenbank weg");
  await settle();
  runs[1]!.resolve([]);
  expect(await next).toEqual([]);
  void sharedCheck(db);
  await settle();
  expect(runs).toHaveLength(3);
});

it("teilt nichts zwischen zwei Datenbanken", async () => {
  const runs = controlledRuns();
  void sharedCheck({} as Datenbank);
  void sharedCheck({} as Datenbank);
  await settle();
  expect(runs).toHaveLength(2);
});
