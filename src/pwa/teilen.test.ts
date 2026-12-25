import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEILEN_CACHE } from "./manifest.ts";
import { geteilteDateien, geteiltHochladen } from "./teilen.ts";

/** Cache Storage im Speicher, so weit sw.js und teilen.ts ihn brauchen */
function cacheSpeicher() {
  const caches = new Map<string, Map<string, Response>>();
  const url = (r: Request | string) => (typeof r === "string" ? r : r.url);
  const offen = (name: string) => {
    const eintraege = caches.get(name) ?? new Map<string, Response>();
    caches.set(name, eintraege);
    return {
      keys: async () => [...eintraege.keys()].map((u) => new Request(u)),
      match: async (r: Request | string) => eintraege.get(url(r))?.clone(),
      put: async (r: Request | string, antwort: Response) => void eintraege.set(url(r), antwort),
      delete: async (r: Request | string) => eintraege.delete(url(r)),
    };
  };
  return {
    has: async (name: string) => caches.has(name),
    open: async (name: string) => offen(name),
    delete: async (name: string) => caches.delete(name),
  };
}

describe("Hochladen geteilter Dateien", () => {
  beforeEach(async () => {
    vi.stubGlobal("caches", cacheSpeicher());
    const cache = await caches.open(TEILEN_CACHE);
    for (const [i, name] of ["a.pdf", "b.pdf", "c.pdf"].entries())
      await cache.put(
        new Request(`https://belegt.test/teilen/datei/${i}`),
        new Response(name, { headers: { "content-type": "application/pdf", "x-belegt-name": name } }),
      );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("entfernt jede angekommene Datei, macht nach einer gescheiterten weiter und lädt beim zweiten Versuch nur den Rest hoch", async () => {
    const angekommen: string[] = [];
    const scheitertBei = (name: string | null) => async (datei: File) => {
      if (datei.name === name) throw new Error("Netz weg");
      angekommen.push(datei.name);
    };
    const first = await geteiltHochladen(scheitertBei("b.pdf"));
    expect(first).toEqual({
      uploaded: 2,
      failed: [expect.objectContaining({ name: "b.pdf", error: expect.any(Error) })],
    });
    expect((await geteilteDateien()).map((d) => d.file.name)).toEqual(["b.pdf"]);
    expect(await geteiltHochladen(scheitertBei(null))).toEqual({ uploaded: 1, failed: [] });
    expect(angekommen).toEqual(["a.pdf", "c.pdf", "b.pdf"]);
    expect(await caches.has(TEILEN_CACHE)).toBe(false);
  });

  it("lässt eine abgelehnte Datei liegen, ohne sie noch einmal zu schicken", async () => {
    const sent: string[] = [];
    const reject = async (file: File) => {
      sent.push(file.name);
      if (file.name === "b.pdf") throw new Error("abgelehnt");
    };
    const { failed } = await geteiltHochladen(reject);
    expect(await geteiltHochladen(reject, new Set(failed.map((f) => f.id)))).toEqual({ uploaded: 0, failed: [] });
    expect(sent).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    expect((await geteilteDateien()).map((d) => d.file.name)).toEqual(["b.pdf"]);
  });
});
