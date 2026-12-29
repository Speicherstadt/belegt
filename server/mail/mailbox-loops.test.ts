import { afterEach, expect, it, vi } from "vitest";
import { mailboxLoops } from "./mailbox-loops.ts";

const { sync, abruf } = vi.hoisted(() => ({
  sync: vi.fn(async (): Promise<{ fehler: null }> => ({ fehler: null })),
  abruf: vi.fn((): Promise<Record<string, object>> => new Promise<never>(() => {})),
}));
vi.mock("./company-mailboxes.ts", () => ({ syncCompanyMailboxes: sync }));
vi.mock("./polling.ts", () => ({ pollAllMailboxes: abruf }));
vi.mock("./imapflow.ts", () => ({ openImapMailbox: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

it("gleicht die Firmenpostfächer weiter ab, auch nach einem Fehler, solange ein langer Abruf noch läuft", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fehler = vi.spyOn(console, "error").mockImplementation(() => {});
  sync.mockRejectedValueOnce(new Error("Datenbank weg"));
  const pausen: number[] = [];
  void mailboxLoops({ db: {} as never, speicher: {} as never }, Buffer.alloc(32), {
    minuten: 5,
    // Drei Runden, dann Schluss: Danach wartet die Schleife für immer
    schlafen: (ms) => (pausen.push(ms) < 3 ? Promise.resolve() : new Promise(() => {})),
  });
  await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(6));
  // Je Runde beide Anbieter; der Fehler bei dem einen hält den anderen nicht auf
  expect((sync.mock.calls as unknown[][]).map((a) => a[2])).toEqual([1, 2, 3].flatMap(() => ["microsoft", "google"]));
  expect(abruf).toHaveBeenCalledTimes(1);
  expect(fehler).toHaveBeenCalledWith("Abgleich der Firmenpostfächer (microsoft) fehlgeschlagen: Datenbank weg");
  expect(new Set(pausen)).toEqual(new Set([3_600_000]));
});

it("macht ohne Pause weiter, solange ein Postfach noch nicht fertig ist", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const ruhe = { neu: 1, doppelt: 0, anhaengeVorhanden: 0, fehler: null, aktionen: {} };
  abruf.mockResolvedValueOnce({ Anna: { ...ruhe, unfertig: true }, Bernd: ruhe }).mockResolvedValueOnce({ Anna: ruhe });
  const pausen: number[] = [];
  void mailboxLoops({ db: {} as never, speicher: {} as never }, Buffer.alloc(32), {
    minuten: 5,
    schlafen: (ms) => (ms < 3_600_000 && pausen.push(ms) < 2 ? Promise.resolve() : new Promise(() => {})),
  });
  await vi.waitFor(() => expect(pausen).toHaveLength(2));
  expect(pausen[0]).toBeLessThanOrEqual(1000);
  expect(pausen[1]).toBe(300_000);
});
