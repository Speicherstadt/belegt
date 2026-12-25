import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/** configs.postgres-start, wie Compose es einhängt; das Volume liegt im Test in einem eigenen Ordner */
function script(file: string, volume: string): string {
  const [, rest] = readFileSync(join(import.meta.dirname, "..", file), "utf8").split(
    "\n  postgres-start:\n    content: |\n",
  );
  const lines = rest!.split("\n");
  return lines
    .slice(0, lines.indexOf(""))
    .map((line) => line.slice(6))
    .join("\n")
    .replaceAll("$$", "$")
    .replaceAll("/var/lib/postgresql", volume);
}

describe.each(["compose.yml", "deploy/compose.yml"])("Start von Postgres in %s", (file) => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
  });

  /** Startet das Image von 19 auf einem Volume mit diesen Datenverzeichnissen */
  function start(existing: string[]) {
    const volume = mkdtempSync(join(tmpdir(), "belegt-postgres-"));
    dirs.push(volume);
    for (const name of existing) {
      mkdirSync(join(volume, name, "docker"), { recursive: true });
      writeFileSync(join(volume, name, "docker", "PG_VERSION"), `${name.replace("alt-", "")}\n`);
    }
    writeFileSync(join(volume, "docker-entrypoint.sh"), '#!/bin/sh\necho "gestartet: $*"\n');
    chmodSync(join(volume, "docker-entrypoint.sh"), 0o755);
    return spawnSync("bash", ["-c", script(file, volume), "start", "postgres"], {
      encoding: "utf8",
      env: { PATH: `${volume}:${process.env.PATH}`, PGDATA: `${volume}/19/docker` },
    });
  }

  it("startet nicht leer neben den Daten einer anderen Hauptversion und sagt, was in .env gehört", () => {
    const run = start(["18"]);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("POSTGRES_VERSION=18 in .env");
  });

  it.each([
    ["neu", []],
    ["wie bisher", ["19"]],
    ["nach dem Umzug", ["alt-18"]],
    ["schon umgezogen, alte Daten noch da", ["18", "19"]],
  ])("startet: %s", (_name, existing) => {
    expect(start(existing).stdout).toBe("gestartet: postgres\n");
  });
});
