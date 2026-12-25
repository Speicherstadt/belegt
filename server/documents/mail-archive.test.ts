import { describe, expect, it } from "vitest";
import { MBOX_MIME_TYPE } from "./mail-archive.ts";
import { detectMimeType } from "./mime-type.ts";

const type = (text: string) => detectMimeType(Buffer.from(text, "latin1"));

describe("MBOX am Inhalt", () => {
  it.each([
    ["RFC 4155", "From mia@example.org Mon Jan  1 00:00:00 2024\nReturn-Path: <mia@example.org>\n"],
    ["Thunderbird", "From - Mon Jan 01 10:20:30 2024\r\nX-Mozilla-Status: 0001\r\n"],
    ["Google Takeout", "From 1789@xxx Mon Jan 01 00:00:00 +0000 2024\nX-GM-THRID: 1789\n"],
    [
      "Leerzeile davor, andere Kodierung im Text",
      "\nFrom a@example.org Mon Jan  1 00:00:00 2024\nSubject: x\n\nGr\xfc\xdfe\n",
    ],
    ["Bytefolge-Marke davor", "\xef\xbb\xbfFrom a@example.org Mon Jan  1 00:00:00 2024\nSubject: x\n"],
    ["Zeile mit Leerzeichen davor", " \nFrom a@example.org Mon Jan  1 00:00:00 2024\nSubject: x\n"],
  ])("erkennt %s", (_name, text) => expect(type(text)).toBe(MBOX_MIME_TYPE));

  it.each([
    ["einen Brief", "From Berlin to Paris\n\nDear Anna,\n"],
    ["einen Brief mit Uhrzeit", "From 10:00 to 12:00 the office is closed.\nPlease call later.\n"],
    ["einen Termin", "From 10:00 to 12:00\nLocation: Room 5\n"],
    ["einen Termin mit Jahr", "From Monday 9:30 until Friday 2024\nNote: bring the contract\n"],
    ["einen Chat", "From Anna, 14:05\nBetreff: Rechnung\n"],
    ["eine einzelne Mail", "From: mia@example.org\nTo: anna@example.org\n\nText\n"],
  ])("lässt %s Text sein", (_name, text) => expect(type(text)).toBe("text/plain"));
});
