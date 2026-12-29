import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { isRunning } from "../test-process.ts";
import { importMail } from "./mail-import.ts";
import { readPstMessages } from "./pst.ts";
import { type PstReading, pstMailsInChild } from "./pst-process.ts";

const EXAMPLES = new URL("../../node_modules/pst-extractor/example/testdata/", import.meta.url);
const EXAMPLE = new URL("pstextractortest@outlook.com.ost", EXAMPLES);
const present = existsSync(EXAMPLE);
const read = (path: URL) => new Uint8Array(readFileSync(path));
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Hilfsprozesse statt pst-child.ts: Sie sprechen dessen Nachrichten und verhalten sich, wie der Test es braucht */
const SEND = `
  import { writeSync } from "node:fs";
  const send = (type, value, body = "") => {
    const header = Buffer.alloc(5); header.writeUInt8(type, 0); header.writeUInt32LE(value, 1);
    writeSync(1, header); if (body) writeSync(1, body);
  };
  const mail = (n) => {
    const eml = "From: a@example.org\\r\\nSubject: Mail " + n + "\\r\\nMessage-ID: <pst-" + n + "@example.org>\\r\\n\\r\\nText " + n;
    send(2, eml.length, eml);
  };`;
/** Hält den Prozess an, ohne dass ein Zeitgeber darin noch liefe */
const HANG = "for (;;) {}";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "belegt-pst-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));
const script = async (name: string, code: string) => {
  const path = join(folder, name);
  await writeFile(path, `${SEND}\n${code}`);
  return path;
};
async function collect(bytes: Uint8Array, options: Partial<PstReading> = {}) {
  const aborted = vi.fn();
  const unlesbar = vi.fn();
  const mails: string[] = [];
  for await (const mail of pstMailsInChild(bytes, { unlesbar, aborted, ...options }))
    mails.push(Buffer.from(mail).toString("latin1"));
  return { mails, aborted: aborted.mock.calls.flat(), unread: unlesbar.mock.calls.flat() };
}
const BYTES = new Uint8Array([1, 2, 3]);

describe("Outlook-Datei im eigenen Prozess", { timeout: 60_000 }, () => {
  it.skipIf(!present)("ergibt dieselben Mails in derselben Reihenfolge wie das Lesen im selben Prozess", async () => {
    for (const name of ["enron.pst", "pstextractortest@outlook.com.ost", "pstextractortestpdf@outlook.com.ost"]) {
      const bytes = read(new URL(name, EXAMPLES));
      const { mails, aborted, unread } = await collect(bytes);
      expect(mails.map((m) => sha256(Buffer.from(m, "latin1")))).toEqual([...readPstMessages(bytes)].map(sha256));
      expect({ aborted, unread }).toEqual({ aborted: [], unread: [] });
    }
  });

  it.skipIf(!present)("meldet, was nicht lesbar ist, und bricht dafür nicht ab", async () => {
    const { mails, aborted, unread } = await collect(read(EXAMPLE).subarray(0, 2000));
    expect({ mails, aborted, unread }).toEqual({ mails: [], aborted: [], unread: [1] });
  });

  it("beendet ein Kind, das stehen bleibt, und behält die Mails bis dahin", async () => {
    const pidFile = join(folder, "pid");
    const child = await script(
      "hang.ts",
      `await Bun.write(${JSON.stringify(pidFile)}, String(process.pid)); mail(1); mail(2); send(1, 3); ${HANG}`,
    );
    // Der Server arbeitet weiter, während er wartet
    const ticks: number[] = [];
    const timer = setInterval(() => ticks.push(Date.now()), 50);
    const { mails, aborted, unread } = await collect(BYTES, { script: child, stallMs: 4_000 });
    clearInterval(timer);
    expect(mails).toHaveLength(2);
    expect(mails[1]).toContain("Subject: Mail 2");
    expect({ aborted, unread }).toEqual({ aborted: ["Stillstand"], unread: [3] });
    expect(ticks.length).toBeGreaterThan(5);
    const pid = Number(await readFile(pidFile, "utf8"));
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false), 5_000);
  });

  it("lässt ein Kind arbeiten, das länger braucht als die Grenze, aber immer wieder etwas meldet", async () => {
    const child = await script(
      "slow.ts",
      "for (let i = 0; i < 12; i++) { send(0, 0); await Bun.sleep(400); } mail(1); send(3, 0);",
    );
    const { mails, aborted } = await collect(BYTES, { script: child, stallMs: 4_000 });
    expect(mails).toHaveLength(1);
    expect(aborted).toEqual([]);
  });

  it("zählt die Zeit nicht mit, in der der Server eine Mail ablegt", async () => {
    const child = await script("fast.ts", "mail(1); mail(2); send(3, 0);");
    const aborted = vi.fn();
    const mails: Uint8Array[] = [];
    for await (const mail of pstMailsInChild(BYTES, { unlesbar: vi.fn(), aborted, script: child, stallMs: 4_000 })) {
      mails.push(mail);
      await new Promise((ok) => setTimeout(ok, 4_500));
    }
    expect(mails).toHaveLength(2);
    expect(aborted).not.toHaveBeenCalled();
  });

  it("nennt ein vorzeitiges Ende, auch mitten in einer Mail", async () => {
    for (const [name, end] of [
      ["exit.ts", "process.exit(1);"],
      ["clean.ts", ""],
      ["cut.ts", 'send(2, 1000, "From: a"); process.exit(0);'],
    ] as const) {
      const { mails, aborted } = await collect(BYTES, { script: await script(name, `mail(1); ${end}`) });
      expect(mails).toHaveLength(1);
      expect(aborted).toEqual(["vorzeitig beendet"]);
    }
  });

  it("beendet ein Kind über der Speichergrenze", async () => {
    const child = await script(
      "hungry.ts",
      `mail(1); const blocks = [];
       for (let i = 0; i < 40; i++) { blocks.push(new Uint8Array(16 * 1024 * 1024).fill(i + 1)); await Bun.sleep(20); }
       ${HANG}`,
    );
    const { mails, aborted } = await collect(BYTES, { script: child, maxMemory: 256 * 1024 * 1024 });
    expect(mails).toHaveLength(1);
    expect(aborted).toEqual(["zu viel Speicher"]);
  });

  it("hält das Kind an, solange der Server nicht weiterliest, und beendet es, wenn er aufhört", async () => {
    const countFile = join(folder, "count");
    const child = await script(
      "many.ts",
      `import { writeFileSync } from "node:fs";
       const eml = Buffer.alloc(1024 * 1024, "a").toString();
       for (let i = 1; i <= 200; i++) { send(2, eml.length); let rest = Buffer.from(eml);
         while (rest.length) rest = rest.subarray(writeSync(1, rest));
         writeFileSync(${JSON.stringify(countFile)}, i + " " + process.pid); }
       send(3, 0);`,
    );
    const reading = pstMailsInChild(BYTES, { unlesbar: vi.fn(), aborted: vi.fn(), script: child });
    await reading.next();
    await new Promise((ok) => setTimeout(ok, 1_500));
    const [written, pid] = (await readFile(countFile, "utf8")).split(" ").map(Number);
    expect(written).toBeLessThan(20);
    await reading.return(undefined);
    await vi.waitFor(() => expect(isRunning(pid!)).toBe(false), 5_000);
  });

  it("gibt dem Kind nichts aus der Umgebung der App", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://geheim");
    const child = await script("env.ts", "send(1, process.env.DATABASE_URL ? 1 : 0); send(3, 0);");
    const { unread } = await collect(BYTES, { script: child }).finally(() => vi.unstubAllEnvs());
    expect(unread).toEqual([0]);
  });
});

describe.skipIf(!present || !testDatenbankUrl)("Abgebrochener PST-Import gegen Postgres", { timeout: 120_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());

  it("behält Original und Mails bis zum Abbruch, nennt ihn und holt den Rest beim nächsten Import", async () => {
    const all = [...readPstMessages(read(EXAMPLE))];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const partly = await script(
      "partly.ts",
      `import { readPstMessages } from ${JSON.stringify(join(import.meta.dirname, "pst.ts"))};
       const bytes = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
       for (const eml of [...readPstMessages(bytes)].slice(0, 3)) {
         send(2, eml.length);
         for (let rest = eml; rest.length; ) rest = rest.subarray(writeSync(1, rest));
       }
       ${HANG}`,
    );
    const first = await importMail(t, read(EXAMPLE), "test", "postfach.ost", (bytes, reading) =>
      pstMailsInChild(bytes, { ...reading, script: partly, stallMs: 8_000 }),
    );
    expect(first.unvollstaendig).toBe(true);
    expect(first.neu).toHaveLength(3);
    expect(warn.mock.calls.flat().join()).toContain("Stillstand");
    warn.mockRestore();
    const stored = await t.sql`select sha256 from dokumente where id in ${t.sql([first.pst!, ...first.neu])}`;
    expect(stored.map((d) => d.sha256).sort()).toEqual([sha256(read(EXAMPLE)), ...all.slice(0, 3).map(sha256)].sort());

    const second = await importMail(t, read(EXAMPLE), "test", "postfach.ost");
    expect(second).not.toHaveProperty("unvollstaendig");
    expect(second.pst).toBe(first.pst);
    expect(second.neu).toHaveLength(all.length - 3);
    expect([...second.doppelt].sort()).toEqual([...first.neu].sort());
  });
});
