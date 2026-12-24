import { describe, expect, it } from "vitest";
import { readJournalReport } from "./journal-report.ts";
import { containedMail, journalReport, reportLines } from "./test-journal-report.ts";

describe("Journalbericht von Exchange lesen", () => {
  const read = (lines: string[], contained = [containedMail("Angebot")], header?: string) =>
    readJournalReport(new Uint8Array(journalReport("Angebot", lines, contained, header)));
  const unreadable = { contained: null, envelope: null };

  it("liest die enthaltene Mail bytegenau und die Empfänger, auch Blindkopie und aufgelöste Verteiler", async () => {
    const report = await read(reportLines("Angebot"));
    expect(Buffer.from(report!.contained!)).toEqual(containedMail("Angebot"));
    expect(report!.envelope).toEqual({
      sender: "anna@example.org",
      recipients: [
        "v1@example.org",
        "v2@example.org",
        "kollege@example.org",
        "vertretung@example.org",
        "geheim-bcc@example.net",
      ],
    });
  });

  it("kennt die übrigen Felder: Recipient, On-Behalf-Of, Mailbox, SentUtc; Reihenfolge von Betreff und ID egal", async () => {
    const report = await read([
      "Sender: sekretariat@example.org",
      "On-Behalf-Of: anna@example.org",
      "Message-ID: <Angebot@example.org>",
      "Subject: Bcc: betreff@example.org",
      "Mailbox: anna@example.org",
      "SentUtc: 11/3/2026 7:12:04 AM",
      "Recipient: extern@example.net",
    ]);
    expect(report!.envelope).toEqual({ sender: "sekretariat@example.org", recipients: ["extern@example.net"] });
  });

  it("nimmt auch den Kopf, den Exchange beim Transport setzt, und bei geschützten Mails die erste Fassung", async () => {
    const both = [containedMail("Angebot"), containedMail("Angebot", "X-Entschluesselt: ja")];
    const report = await read(reportLines("Angebot"), both, "X-MS-Exchange-Organization-Journal-Report:");
    expect(Buffer.from(report!.contained!)).toEqual(both[0]);
  });

  it("hält eine Mail ohne die Kopfzeile nicht für einen Bericht, auch wenn sie so aussieht", async () => {
    expect(await read(reportLines("Angebot"), [containedMail("Angebot")], "")).toBeNull();
    expect(await readJournalReport(new Uint8Array(containedMail("Angebot")))).toBeNull();
  });

  it.each([
    ["ohne Absender", reportLines("Angebot").slice(1)],
    ["ohne Empfänger", reportLines("Angebot").slice(0, 3)],
    ["mit einem Empfänger, der keine Adresse ist", [...reportLines("Angebot"), "Bcc: Geheim"]],
    ["mit zwei Absendern", ["Sender: chef@example.org", ...reportLines("Angebot")]],
    ["mit der Message-ID einer anderen Mail", reportLines("Anderes")],
  ])("meldet einen Bericht %s als nicht lesbar", async (_name, lines) => {
    expect(await read(lines)).toEqual(unreadable);
  });

  it("meldet einen Bericht ohne enthaltene Mail als nicht lesbar", async () => {
    expect(await read(reportLines("Angebot"), [])).toEqual(unreadable);
  });
});
