import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { expect, it } from "vitest";

const run = async (finish: string) => {
  const child = spawn("bun", [
    "-e",
    `import { onShutdown } from ${JSON.stringify(join(import.meta.dirname, "shutdown.ts"))};
     onShutdown(${finish}, 500); setInterval(() => {}, 1000); console.log("bereit");`,
  ]);
  const log: string[] = [];
  child.stdout.on("data", (d) => log.push(String(d)));
  child.stderr.on("data", (d) => log.push(String(d)));
  await once(child.stdout, "data");
  child.kill("SIGTERM");
  const [code] = await once(child, "close");
  return { code, log: log.join("") };
};

it.each([
  ["wenn alles aufgeräumt ist", `async () => console.log("aufgeräumt")`, "aufgeräumt"],
  ["auch wenn das Aufräumen scheitert", `async () => { throw new Error("Datenbank weg"); }`, "Beenden: Datenbank weg"],
  ["auch wenn das Aufräumen hängt", `() => { console.log("hängt"); return new Promise(() => {}); }`, "hängt"],
])("endet bei SIGTERM mit Code 0, %s", { timeout: 20_000 }, async (_name, finish, message) => {
  const { code, log } = await run(finish);
  expect(log).toContain(message);
  expect(code).toBe(0);
});
