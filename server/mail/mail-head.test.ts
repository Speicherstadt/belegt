import { spawnSync } from "node:child_process";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbank, testDatenbankUrl } from "../test-db.ts";
import { hidesBcc } from "./bcc.ts";
import { readHead, withoutBcc, withoutForwardedBcc } from "./mail-head.ts";

const RULE = "-".repeat(20);
const HEAD = "From: a@example.org\r\nTo: b@example.org\r\nSubject: s\r\n";
const BCC = "blind@example.net";
const bytes = (text: string) => new TextEncoder().encode(text);

/** Misst in Bun, denn dort läuft der Server; Vitest nutzt eine andere Maschine für reguläre Ausdrücke */
function inBun<T>(code: string): T {
  const run = spawnSync("bun", ["-e", code], { cwd: import.meta.dirname, encoding: "utf8", timeout: 60_000 });
  return JSON.parse(run.stdout.trim().split("\n").at(-1) || "null") as T;
}

describe("Laufzeit", { timeout: 90_000 }, () => {
  it("liest einen Text mit vielen eingerückten Zeilen zügig und ohne Blindkopien", () => {
    const r = inBun<{ ms: number; bcc: boolean }>(`import { withoutForwardedBcc } from "./mail-head.ts";
      const indented = (" ".repeat(10) + "\\n").repeat(5_000);
      const text = "${RULE}\\nFrom: a\\n" + indented + "x\\n${RULE}\\nFrom: a\\n" + indented + "Bcc: ${BCC}\\n${RULE}\\n";
      const start = performance.now();
      const out = withoutForwardedBcc(text);
      console.log(JSON.stringify({ ms: performance.now() - start, bcc: out.includes("${BCC}") }));`);
    expect(r.bcc).toBe(false);
    expect(r.ms).toBeLessThan(500);
  });

  it("prüft große Dateien zügig und mit wenig Speicher; nur eine Mail ohne Ende des Kopfs gilt als unklar", () => {
    const r = inBun<{ ms: number; mb: number; hides: boolean[] }>(`import { hidesBcc } from "./bcc.ts";
      const files = ["a:b\\n", "\\n", "Zeile\\n"].map((l) => Buffer.from(l.repeat(Math.ceil((50 * 1024 * 1024) / l.length))));
      const start = performance.now();
      const hides = [];
      for (const f of files) hides.push(await hidesBcc(f, [], false));
      hides.push(await hidesBcc(files[0], [], true));
      console.log(JSON.stringify({ ms: performance.now() - start, mb: process.memoryUsage().rss / 1048576, hides }));`);
    expect(r.hides).toEqual([false, false, false, true]);
    expect(r.ms).toBeLessThan(3_000);
    expect(r.mb).toBeLessThan(1_000);
  });
});

describe("Kopf", () => {
  it("liest höchstens 1 MiB; endet der Kopf bis dahin nicht, gilt er als unklar", () => {
    const long = (size: number) => bytes(`${HEAD}${"X-Test: 1\r\n".repeat(size / 11)}\r\nText`);
    expect(readHead(long(500_000)).clear).toBe(true);
    expect(readHead(long(1_200_000)).clear).toBe(false);
  });

  it.each([
    ["mit Leerzeile vorn", "\r\n"],
    ["mit Leerraum vorn", " \t\r\n\n"],
    ["mit maskierter Trennzeile", ">From a Thu\r\n"],
    ["mit Byte Order Mark", "\ufeff"],
  ])("erkennt ihn für die Herausgabe und für den Suchtext gleich: %s", async (_name, before) => {
    const raw = `${before}${HEAD}Bcc: ${BCC},\r\n zweite@example.net\r\n\r\nInhalt`;
    for (const isMail of [true, false]) {
      expect(await hidesBcc(bytes(raw), [], isMail)).toBe(true);
      expect(withoutBcc(raw, isMail)).not.toContain("example.net");
      expect(withoutBcc(raw, isMail)).toContain("Inhalt");
    }
  });

  it("nimmt die Zeilen aus einer Mail auch dann, wenn sich ihr Kopf nicht lesen lässt", () => {
    const raw = `Hinweis\n${HEAD}Bcc: ${BCC}\n\nInhalt`;
    expect(withoutBcc(raw, true)).not.toContain(BCC);
    // Eine gewöhnliche Textdatei bleibt, wie sie ist
    expect(withoutBcc(raw, false)).toBe(raw);
  });
});

describe("ohne Blindkopien", () => {
  const attachment = (text: string) =>
    `${HEAD}Content-Type: multipart/mixed; boundary=q\r\n\r\n--q\r\nContent-Type: text/plain; name=n.txt\r\nContent-Disposition: attachment\r\n\r\n${text}\r\n--q--\r\n`;

  it.each([
    ["undisclosed-recipients:;"],
    ["Undisclosed recipients: ;"],
    ['"undisclosed-recipients":;'],
    ["unlisted-recipients:;"],
    [""],
  ])("gibt eine Mail heraus, deren Bcc niemanden nennt: „%s“", async (value) => {
    expect(await hidesBcc(bytes(`${HEAD}Bcc: ${value}\r\n\r\nx`), [], true)).toBe(false);
  });

  it("zählt eine Gruppe mit Namen oder Adressen weiter", async () => {
    for (const value of ["Vorstand:;", `undisclosed-recipients: ${BCC};`, "undisclosed-recipients:;, Mia"])
      expect(await hidesBcc(bytes(`${HEAD}Bcc: ${value}\r\n\r\nx`), [], true), value).toBe(true);
  });

  it("gibt einen Textanhang heraus, der nur zufällig wie ein Kopf beginnt", async () => {
    const note = "From: Berlin\r\nTo: Hamburg\r\nDer Zug fährt um acht";
    expect(await hidesBcc(bytes(attachment(note)), [], true)).toBe(false);
    // Mit einer Zeile Bcc oder einem Aufbau, in dem noch eine Mail stecken kann, nicht
    for (const more of [`Bcc: ${BCC}`, "Content-Transfer-Encoding: base64"])
      expect(await hidesBcc(bytes(attachment(`${note}\r\n${more}`)), [], true), more).toBe(true);
  });
});

/** Texte mit und ohne Block, wie postal-mime ihn vor eine Mail im Text setzt */
const BLOCKS: [string, string, string][] = [
  ["einzeln", `${RULE}\nFrom: a\nBcc: b\n${RULE}\nText`, `${RULE}\nFrom: a\n${RULE}\nText`],
  ["gefaltet", `Hallo\n${RULE}\nFrom: a\nBcc: b\n   c\nCc: d\n${RULE}`, `Hallo\n${RULE}\nFrom: a\nCc: d\n${RULE}`],
  ["mit Wagenrücklauf", `${RULE}\r\nTo: a\r\nBcc: b\r\n${RULE}\r\n`, `${RULE}\r\nTo: a\r\n${RULE}\r\n`],
  ["mit Zeilentrenner im Namen", `${RULE}\nFrom: a\u2028b\nBcc: b\n${RULE}`, `${RULE}\nFrom: a\u2028b\n${RULE}`],
  ["zwei hintereinander", `${RULE}\nBcc: b\n${RULE}\nBcc: c\n${RULE}`, `${RULE}\n${RULE}\n${RULE}`],
  ["ohne Ende", `${RULE}\nFrom: a\nBcc: b\nText`, `${RULE}\nFrom: a\nBcc: b\nText`],
  ["ohne Anfang", `Bcc: b\n${RULE}`, `Bcc: b\n${RULE}`],
  ["leer", "", ""],
];

it.each(BLOCKS)("nimmt Blindkopien aus dem Block einer Mail im Text: %s", (_name, text, expected) => {
  expect(withoutForwardedBcc(text)).toBe(expected);
});

describe.skipIf(!testDatenbankUrl)("belegt_mail_text gegen Postgres", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await testDatenbank();
  });
  afterAll(() => sql?.end());

  it("rechnet wie der Server", async () => {
    const parts = [RULE, `${RULE}\r`, "From: a", "Bcc: b", " c", "", "Text", "Cc: d", "\tx", "bcc: e"];
    // Feste Folge statt Zufall, damit ein Fehler wiederkommt
    const texts = Array.from({ length: 400 }, (_, i) =>
      Array.from({ length: 9 }, (_, k) => parts[(i * 7919 + k * k * 31 + (i >> k)) % parts.length]).join("\n"),
    );
    const all = [...BLOCKS.map((b) => b[1]), ...texts];
    const rows =
      await sql`select belegt_mail_text(t) as text from unnest(${all}::text[]) with ordinality u(t, n) order by n`;
    expect(rows.map((r) => r.text)).toEqual(all.map(withoutForwardedBcc));
    expect(all.filter((t) => withoutForwardedBcc(t) !== t).length).toBeGreaterThan(BLOCKS.length);
  });
});
