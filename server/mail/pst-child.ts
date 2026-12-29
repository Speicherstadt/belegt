import { writeSync } from "node:fs";
import { readPstMessages } from "./pst.ts";
import { FRAME, HEADER_BYTES, MAX_MAIL_BYTES } from "./pst-process.ts";

/*
 * Liest eine Outlook-Datei in einem eigenen Prozess (siehe pst-process.ts): Datei auf stdin, auf stdout nacheinander die
 * Nachrichten. Geschrieben wird ohne Puffer: Solange der Server nicht liest, hält das Schreiben diesen Prozess an.
 */

// pst-extractor schreibt eigene Meldungen mit console.log; auf stdout stünden sie zwischen den Nachrichten
console.log = console.error;

function write(bytes: Uint8Array): void {
  const written = writeSync(1, bytes);
  if (written < bytes.length) write(bytes.subarray(written));
}

function send(type: number, value = 0): void {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt8(type, 0);
  header.writeUInt32LE(value, 1);
  write(header);
}

const unreadable = (count: number) => send(FRAME.unreadable, count);
const bytes = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
for (const mail of readPstMessages(bytes, unreadable, () => send(FRAME.progress))) {
  if (mail.length > MAX_MAIL_BYTES) unreadable(1);
  else {
    send(FRAME.mail, mail.length);
    write(mail);
  }
}
send(FRAME.end);
