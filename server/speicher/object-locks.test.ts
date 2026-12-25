import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aufnehmenEinmal } from "../dokumente/doppelt.ts";
import { einordnen } from "../einordnung/einordnung.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { sperrenAbgleichen } from "./objektsperren.ts";

describe.skipIf(!testDatenbankUrl)("Sperren im Bucket bei Dateien, die sich nicht sperren lassen", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());

  it("sperrt alle übrigen, auch wenn mehr scheitern, als in einen Lauf passen", async () => {
    const hashes: string[] = [];
    for (let i = 0; i < 12; i++) {
      const { dokument } = await aufnehmenEinmal(t, {
        bytes: new TextEncoder().encode(`Sperre ${i}`),
        dateiname: `${i}.txt`,
        quelle: "upload",
        akteur: "a",
      });
      await einordnen(t.db, dokument!.id, { art: "beleg", entstanden: "2026-01-01" }, "a");
      hashes.push(dokument!.sha256);
    }
    const broken = new Set([...hashes].sort().slice(0, 8));
    const locked = new Set<string>();
    const speicher = {
      ...t.speicher,
      auflisten: () => (async function* () {})(),
      sperren: async (sha256: string) => {
        if (broken.has(sha256)) throw new Error("S3 Sperre: 404 NoSuchKey");
        locked.add(sha256);
      },
    };
    /** Läufe wie im Worker, bis alle Dateien einmal dran waren */
    const round = async () => {
      const position = { ab: "" };
      const runs: { gesetzt: number; fehler: string | null }[] = [];
      do {
        const r = await sperrenAbgleichen(t.db, speicher, { stapel: 3, ...position });
        position.ab = r.weiter;
        runs.push(r);
      } while (position.ab && runs.length < 10);
      return { set: runs.reduce((n, r) => n + r.gesetzt, 0), errors: runs.filter((r) => r.fehler).length };
    };
    expect(await round()).toEqual({ set: 4, errors: 3 });
    expect(locked).toEqual(new Set(hashes.filter((h) => !broken.has(h))));
    // Die nächste Runde versucht die gescheiterten wieder
    broken.clear();
    expect(await round()).toEqual({ set: 8, errors: 0 });
  });
});
