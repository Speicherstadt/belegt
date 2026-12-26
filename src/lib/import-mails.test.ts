import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api.ts";
import { ApiFehler } from "./api-aufruf.ts";
import { importMails } from "./import-mails.ts";

afterEach(() => vi.restoreAllMocks());

it("importiert nach einer gescheiterten Datei die übrigen und nennt sie mit Grund", async () => {
  const seen: string[] = [];
  vi.spyOn(api, "mailsImportieren").mockImplementation(async (file) => {
    seen.push(file.name);
    if (file.name === "kaputt.eml") throw new ApiFehler(400, "Das ist keine Mail");
    return { neu: [file.name], doppelt: [] } as never;
  });
  const files = ["a.eml", "kaputt.eml", "b.mbox"].map((name) => new File(["x"], name));
  expect(await importMails(files)).toEqual({
    results: [
      { neu: ["a.eml"], doppelt: [] },
      { neu: ["b.mbox"], doppelt: [] },
    ],
    failed: [{ name: "kaputt.eml", reason: "Das ist keine Mail" }],
  });
  expect(seen).toEqual(["a.eml", "kaputt.eml", "b.mbox"]);
});
