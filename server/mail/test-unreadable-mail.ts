import { randomBytes } from "node:crypto";

const HEAD = ["From: anna@example.org", "To: b@example.org", "Subject: Kopf bleibt lesbar"];
const eml = (lines: string[]) => new Uint8Array(Buffer.from(lines.join("\r\n"), "latin1"));
const hex = (bytes: number) => randomBytes(bytes).toString("hex");
/** Lauter verschiedene Wörter, mehr als ein Eintrag im Suchindex von Postgres fasst (1 MB) */
const manyWords = () => Array.from({ length: 150_000 }, () => hex(5)).join(" ");

export const withAttachment = (text: string) =>
  new Uint8Array(
    Buffer.from(
      [
        ...HEAD,
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "Content-Type: text/plain; charset=utf-8",
        "",
        text,
        "--b",
        "Content-Type: application/x-test",
        'Content-Disposition: attachment; filename="plan.txt"',
        "",
        "Inhalt",
        "--b--",
        "",
      ].join("\r\n"),
    ),
  );

/** Viel Text aus lauter verschiedenen Wörtern, dazu ein Anhang */
export const longTextWithAttachment = () =>
  withAttachment(Array.from({ length: 30_000 }, () => hex(5).replace(/^.{5}/, "$&-")).join(" "));

/** Mails, die der Parser an einer seiner Grenzen ablehnt; mit dem Betreff, der sich trotzdem lesen lässt */
export const UNPARSABLE: [string, () => Uint8Array, string][] = [
  [
    "mit sehr vielen Ebenen",
    () => {
      const levels = Array.from({ length: 260 }, (_, i) => [
        `Content-Type: multipart/mixed; boundary="n${i}"`,
        "",
        `--n${i}`,
      ]);
      return eml([...HEAD, ...levels.flat(), "", "Text", ""]);
    },
    "Kopf bleibt lesbar",
  ],
  [
    "mit sehr vielen Teilen",
    () => {
      const parts = Array.from({ length: 10_005 }, () => ["--b", "", "x"]);
      return eml([...HEAD, 'Content-Type: multipart/mixed; boundary="b"', "", ...parts.flat(), "--b--", ""]);
    },
    "Kopf bleibt lesbar",
  ],
  [
    "mit sehr großem Kopf",
    () => eml([...HEAD, ...Array.from({ length: 2300 }, () => `X-Lang: ${"a".repeat(990)}`), "", "Text", ""]),
    "Kopf bleibt lesbar",
  ],
];

/** Mails, deren Angaben so nicht in die Datenbank passen; mit dem, was davon gespeichert wird */
export const UNSTORABLE: [string, () => Uint8Array, Record<string, unknown>][] = [
  [
    "mit sehr langer Message-ID",
    () => eml([...HEAD, `Message-ID: <${hex(3000)}@x>`, "", "Text"]),
    { messageId: null, betreff: "Kopf bleibt lesbar", text: "Text" },
  ],
  [
    "mit sehr langem Absender",
    () => eml([`From: ${hex(3000)}@example.org`, "Subject: S", "", "Text"]),
    { von: null, betreff: "S", text: "Text" },
  ],
  [
    "mit sehr langem Betreff",
    () => eml(["From: anna@example.org", `Subject: ${manyWords()}`, "", "Text"]),
    { von: "anna@example.org", text: "Text" },
  ],
  ["mit sehr viel Text", () => eml([...HEAD, "", manyWords()]), { betreff: "Kopf bleibt lesbar" }],
  [
    "mit dem Jahr 0",
    () => eml([...HEAD, "Date: 0000-01-01T00:00:00Z", "", "Text"]),
    { gesendetAm: null, betreff: "Kopf bleibt lesbar", text: "Text" },
  ],
  [
    "mit sehr langem Dateinamen am Anhang",
    () =>
      eml([
        ...HEAD,
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "",
        "Text",
        "--b",
        "Content-Type: application/x-test",
        `Content-Disposition: attachment; filename="${manyWords()}"`,
        "",
        "Inhalt",
        "--b--",
        "",
      ]),
    { betreff: "Kopf bleibt lesbar", text: "Text" },
  ],
  [
    "mit U+0000 in allen Angaben",
    () =>
      eml([
        'From: "a\0b" <a\0c@example.org>',
        "To: b\0@example.org",
        "Cc: c\0@example.org",
        "Subject: S\0T",
        "Message-ID: <a\0b@x>",
        "In-Reply-To: <d\0@x>",
        "References: <c\0@x>",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "",
        "x\0y",
        "--b",
        'Content-Type: a\0b/c; name="n\0m"',
        'Content-Disposition: attachment; filename="n\0m"',
        "",
        "Inhalt",
        "--b--",
        "",
      ]),
    { betreff: "ST", messageId: "<ab@x>" },
  ],
];
