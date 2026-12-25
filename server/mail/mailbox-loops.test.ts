import { afterEach, expect, it, vi } from "vitest";
import { mailboxLoops } from "./mailbox-loops.ts";

const { sync, abruf } = vi.hoisted(() => ({
  sync: vi.fn(async (): Promise<{ fehler: null }> => ({ fehler: null })),
  abruf: vi.fn(() => new Promise<never>(() => {})),
}));
vi.mock("./company-mailboxes.ts", () => ({ syncCompanyMailboxes: sync }));
vi.mock("./abruf.ts", () => ({ alleAbrufen: abruf }));
vi.mock("./imapflow.ts", () => ({ imapOeffnen: vi.fn() }));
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
