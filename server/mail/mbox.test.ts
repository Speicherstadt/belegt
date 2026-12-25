import { describe, expect, it } from "vitest";
import { istMbox, mboxAufteilen } from "./mbox.ts";

const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("mboxAufteilen", () => {
  it("trennt an den From-Zeilen und lässt die Trennzeilen weg", () => {
    const archiv = Buffer.from(
      "From a@example.com Tue Nov  3 08:12:04 2026\nSubject: Eins\n\nText eins\n\nFrom b@example.com Wed Nov  4 09:00:00 2026\nSubject: Zwei\n\nText zwei\n",
      "latin1",
    );
    const mails = mboxAufteilen(archiv).map(text);
    expect(mails).toEqual(["Subject: Eins\n\nText eins\n", "Subject: Zwei\n\nText zwei\n"]);
  });

  it("nimmt genau ein > vor maskierten From-Zeilen weg (mboxrd)", () => {
    const archiv = Buffer.from(
      "From a@x Tue Nov  3 08:12:04 2026\nSubject: Zitat\n\n>From damals\n>>From noch früher\n",
      "latin1",
    );
    expect(text(mboxAufteilen(archiv)[0]!)).toBe("Subject: Zitat\n\nFrom damals\n>From noch früher\n");
  });

  it("gibt gleichen Mails gleiche Bytes, auch der letzten mit Leerzeile am Dateiende (RFC 4155)", () => {
    // So schreibt etwa Pythons mailbox: nach jeder Mail eine Leerzeile, auch nach der letzten
    const mail = "Subject: X\n\n>From hier\nText\n";
    const lf = `From MAILER-DAEMON Sat Nov 14 12:06:33 2026\n${mail}\n`.repeat(2);
    expect(mboxAufteilen(Buffer.from(lf, "latin1")).map(text)).toEqual([
      "Subject: X\n\nFrom hier\nText\n",
      "Subject: X\n\nFrom hier\nText\n",
    ]);
    const crlf = lf.replaceAll("\n", "\r\n");
    expect(mboxAufteilen(Buffer.from(crlf, "latin1")).map(text)).toEqual([
      "Subject: X\r\n\r\nFrom hier\r\nText\r\n",
      "Subject: X\r\n\r\nFrom hier\r\nText\r\n",
    ]);
  });

  it("trennt nicht an einer Zeile im Text, die ein Programm nicht maskiert hat", () => {
    const eins = "Subject: Eins\n\nHallo\nFrom there on alles gut\n\nFrom now on: auch hier\nweiter\n";
    const archiv = `From a@x Tue Nov  3 08:12:04 2026\n${eins}\nFrom - Wed Nov  4 09:00:00 2026\nSubject: Zwei\n\nText\n`;
    expect(mboxAufteilen(Buffer.from(archiv)).map(text)).toEqual([eins, "Subject: Zwei\n\nText\n"]);
  });

  it("trennt auch ohne Datum in der Zeile und mit Datum ohne Leerzeile davor", () => {
    const archiv =
      "From \r\nSubject: Eins\r\n\r\nText\r\n\r\nFrom b@x\r\nSubject: Zwei\r\n\r\nText\r\nFrom c@x Tue Nov  3 08:12:04 2026\r\nSubject: Drei\r\n\r\nText\r\n";
    expect(mboxAufteilen(Buffer.from(archiv)).map((m) => text(m).split("\r\n")[0])).toEqual([
      "Subject: Eins",
      "Subject: Zwei",
      "Subject: Drei",
    ]);
  });

  it.each(["\n", "\r\n\r\n", "\uFEFF", "\uFEFF\n"])("erkennt ein Archiv, vor dem noch etwas steht (%j)", (davor) => {
    const archiv = Buffer.from(`${davor}From a@x Tue Nov  3 08:12:04 2026\nSubject: Eins\n\nText\n`);
    expect(istMbox(archiv)).toBe(true);
    expect(mboxAufteilen(archiv).map(text)).toEqual(["Subject: Eins\n\nText\n"]);
  });

  it("hält eine Mail, deren Text mit From beginnt, nicht für ein Archiv", () => {
    expect(istMbox(Buffer.from("\nFrom there on alles gut\n"))).toBe(false);
    expect(istMbox(Buffer.from("Subject: X\n\nFrom a@x Tue Nov  3 08:12:04 2026\n"))).toBe(false);
  });

  it("lässt Bytes außerhalb von ASCII unverändert", () => {
    const bytes = new Uint8Array([...Buffer.from("From a@x Tue Nov  3 08:12:04 2026\n\n"), 0xc3, 0xbc, 0xff, 0x0a]);
    expect([...mboxAufteilen(bytes)[0]!]).toEqual([0x0a, 0xc3, 0xbc, 0xff, 0x0a]);
  });

  it("findet in leeren oder fremden Dateien keine Mail", () => {
    expect(mboxAufteilen(new Uint8Array(0))).toEqual([]);
    expect(mboxAufteilen(Buffer.from("Subject: keine Trennzeile\n"))).toEqual([]);
  });
});
