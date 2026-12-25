import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { testDatenbank, testDatenbankUrl } from "./test-db.ts";

/** Worker und SMTP-Journal starten auch ohne den Server; auf einer neueren Datenbank arbeitet keiner von beiden */
it.skipIf(!testDatenbankUrl).each(["worker", "smtp"])(
  "%s startet nicht auf einer Datenbank, die eine neuere Version schon umgestellt hat",
  { timeout: 30_000 },
  async (name) => {
    const sql = await testDatenbank();
    try {
      await sql`insert into drizzle.__drizzle_migrations (hash, created_at) values ('neuer', 99999999999999)`;
      const run = spawnSync("bun", [`server/${name}.ts`], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: testDatenbankUrl,
          BETTER_AUTH_SECRET: "x".repeat(32),
          BELEGT_SCHLUESSEL: Buffer.alloc(32, 1).toString("base64"),
          SMTP_PORT: "25899",
        },
      });
      expect(run.stderr).toContain("gehört zu einer neueren Version");
      expect(run.status).toBe(1);
    } finally {
      await sql.end();
    }
  },
);
