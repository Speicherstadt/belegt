import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api.ts";
import { ApiFehler } from "./api-aufruf.ts";
import { isRejected, uploadFiles } from "./upload-files.ts";

describe("Mehrere Dateien hochladen", () => {
  afterEach(() => vi.restoreAllMocks());

  it("macht nach einer abgelehnten Datei weiter und nennt sie mit Grund", async () => {
    const seen: string[] = [];
    vi.spyOn(api, "hochladen").mockImplementation(async (file) => {
      seen.push(file.name);
      if (file.name === "b.pst") throw new ApiFehler(403, "Nimmt nur der Inhaber auf");
      if (file.name === "c.pdf") return { doppelt: { dateiname: file.name, id: null, asn: null } };
      return { dokument: {} as never };
    });
    const steps: number[] = [];
    const result = await uploadFiles(
      ["a.pdf", "b.pst", "c.pdf", "d.pdf"].map((name) => new File(["x"], name)),
      (r) => steps.push(r.added + r.duplicates.length + r.failed.length),
    );
    expect(seen).toEqual(["a.pdf", "b.pst", "c.pdf", "d.pdf"]);
    expect(result.added).toBe(2);
    expect(result.duplicates.map((d) => d.dateiname)).toEqual(["c.pdf"]);
    expect(result.failed).toEqual([{ name: "b.pst", reason: "Nimmt nur der Inhaber auf" }]);
    expect(steps).toEqual([1, 2, 3, 4]);
  });

  it("zählt ab einem früheren Ergebnis weiter, ohne es zu ändern", async () => {
    vi.spyOn(api, "hochladen").mockResolvedValue({ dokument: {} as never });
    const before = { added: 1, duplicates: [], failed: [{ name: "alt", reason: "x" }] };
    expect(await uploadFiles([new File(["x"], "neu")], undefined, before)).toEqual({ ...before, added: 2 });
    expect(before.added).toBe(1);
  });

  it("unterscheidet Ablehnung und Störung", () => {
    expect([400, 403, 413].every((status) => isRejected(new ApiFehler(status, "x")))).toBe(true);
    expect([new ApiFehler(503, "x"), new ApiFehler(401, "x"), new TypeError("Netz weg")].some(isRejected)).toBe(false);
  });
});
