/*
 * Nachgebaute Journalberichte von Exchange für Tests, nach Microsofts Beschreibung ([MS-XJRNL], „Envelope-Part
 * Structure“ und „Structure Examples“; „Journaling in Exchange Server“). Kein echtes Beispiel.
 */
const crlf = (lines: string[]) => Buffer.from(lines.join("\r\n"), "latin1");

/** Die Mail, die der Bericht enthält; 8bit in ISO-8859-1, damit ein Umkodieren auffiele */
export const containedMail = (subject: string, ...headers: string[]): Buffer =>
  crlf([
    "From: Anna <anna@example.org>",
    "To: Vertrieb <vertrieb@example.org>",
    "Cc: kollege@example.org",
    `Subject: ${subject}`,
    "Date: Tue, 03 Nov 2026 08:12:04 +0100",
    `Message-ID: <${subject.replace(/\W/g, "")}@example.org>`,
    ...headers,
    "Content-Type: text/plain; charset=iso-8859-1",
    "Content-Transfer-Encoding: 8bit",
    "",
    "Gr\u00fc\u00dfe, das Angebot.  ",
    "",
  ]);

/** Zeilen des Berichts zu containedMail: ein aufgelöster Verteiler, Cc, eine Weiterleitung und eine Blindkopie */
export const reportLines = (subject: string): string[] => [
  "Sender: anna@example.org",
  `Subject: ${subject}`,
  `Message-Id: <${subject.replace(/\W/g, "")}@example.org>`,
  "To: v1@example.org, Expanded: vertrieb@example.org",
  "To: v2@example.org, Expanded: vertrieb@example.org",
  "Cc: kollege@example.org",
  "Cc: vertretung@example.org, Forwarded: kollege@example.org",
  "Bcc: geheim-bcc@example.net",
];

export function journalReport(
  subject: string,
  lines: string[],
  contained: Buffer[],
  header = "X-MS-Journal-Report:",
  boundary = "bericht",
): Buffer {
  return Buffer.concat([
    crlf([
      "From: Microsoft Exchange <exchange@example.org>",
      "To: journal@belegt.example",
      `Subject: ${subject}`,
      "Message-ID: <bericht@example.org>",
      ...(header ? [header] : []),
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="us-ascii"',
      "",
      ...lines,
      "",
    ]),
    ...contained.flatMap((c) => [crlf([`--${boundary}`, "Content-Type: message/rfc822", "", ""]), c, crlf(["", ""])]),
    crlf([`--${boundary}--`, ""]),
  ]);
}
