import PostalMime from "postal-mime";
import { describe, expect, it, vi } from "vitest";
import { readJournaled, readJournalReport } from "./journal-report.ts";
import { containedMail, journalReport, reportLines } from "./test-journal-report.ts";
import { UNPARSABLE } from "./test-unreadable-mail.ts";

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

  it.each([
    ["U+0000", "a\u0000b@example.org"],
    ["ein anderes Steuerzeichen", "a\u0007b@example.org"],
    ["zwei Adressen", "a@example.org b@example.org"],
    ["einen Zusatz, den Belegt nicht kennt", "a@example.org, Sonstwas: b@example.org"],
  ])("meldet einen Bericht als nicht lesbar, wenn ein Empfänger %s enthält", async (_name, recipient) => {
    expect(await read([...reportLines("Angebot"), `Bcc: ${recipient}`])).toEqual(unreadable);
  });

  it("liest auch sehr lange Zeilen in kurzer Zeit", async () => {
    const started = Date.now();
    const long = [" ".repeat(200_000), "\t,".repeat(100_000), "a@".repeat(100_000), ":".repeat(200_000)];
    for (const part of long) {
      await read([...reportLines("Angebot"), `Mailbox: a${part}b`]);
      await read([...reportLines("Angebot"), `Bcc: a${part}b`]);
      await read([...reportLines("Angebot"), `Bcc: x@example.org${part}, Expanded: v@example.org`]);
    }
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 60_000);

  const smtp = { sender: "exchange@example.org", recipients: ["journal@belegt.example"] };
  it.each(UNPARSABLE)(
    "hält einen Bericht für nicht lesbar, dessen Mail sich nicht zerlegen lässt: %s",
    async (_n, make) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const mail = Buffer.concat([Buffer.from("Message-ID: <Angebot@example.org>\r\n"), make()]);
      const raw = new Uint8Array(journalReport("Angebot", reportLines("Angebot"), [mail]));
      expect(await readJournalReport(raw)).toEqual(unreadable);
      const on = await readJournaled(raw, smtp, true);
      expect(on.deliveries).toEqual([{ ...smtp, origin: "unlesbarer_bericht" }]);
      expect(on.mail).toMatchObject({ text: "", attachments: [], subject: "Angebot" });
      // Ohne Schalter wie jede andere Mail
      expect((await readJournaled(raw, smtp, false)).deliveries).toEqual([{ ...smtp, origin: "umschlag" }]);
      vi.restoreAllMocks();
    },
  );

  it("hält auch einen Bericht für nicht lesbar, der sich selbst nicht zerlegen lässt", async () => {
    for (const [name, make] of UNPARSABLE) {
      const [head, body] = [Buffer.from("X-MS-Journal-Report:\r\n"), Buffer.from(make())];
      expect(await readJournalReport(new Uint8Array(Buffer.concat([head, body]))), name).toEqual(unreadable);
      expect(await readJournalReport(new Uint8Array(body)), name).toBeNull();
    }
  });

  it("urteilt nicht über einen Bericht, wenn gerade der Arbeitsspeicher fehlt", async () => {
    const parse = vi.spyOn(PostalMime, "parse");
    try {
      parse.mockRejectedValueOnce(new RangeError("Array buffer allocation failed"));
      await expect(read(reportLines("Angebot"))).rejects.toThrow(RangeError);
      // Eine zu tiefe Verschachtelung ist auch ein RangeError, bleibt aber
      parse.mockRejectedValueOnce(new RangeError("Maximum call stack size exceeded"));
      expect(await read(reportLines("Angebot"))).toEqual(unreadable);
    } finally {
      parse.mockRestore();
    }
  });

  it("nimmt eine enthaltene Mail an, deren Message-ID nur zu lang für die Datenbank ist", async () => {
    const id = `<${"a".repeat(1200)}@example.org>`;
    const mail = Buffer.from(`From: anna@example.org\r\nMessage-ID: ${id}\r\n\r\nText`);
    const lines = ["Sender: anna@example.org", `Message-ID: ${id}`, "To: b@example.org"];
    expect((await read(lines, [mail]))?.envelope?.recipients).toEqual(["b@example.org"]);
  });

  it("meldet einen Bericht ohne enthaltene Mail als nicht lesbar", async () => {
    expect(await read(reportLines("Angebot"), [])).toEqual(unreadable);
  });
});
