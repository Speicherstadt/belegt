import PostalMime, { addressParser } from "postal-mime";
import { outOfMemory } from "./eml.ts";
import { type Head, readHead } from "./mail-head.ts";

/*
 * Blindkopien im Original einer Mail. Legt ein Mailprogramm die Mail unter „Gesendet“ ab, kann im Kopf eine Zeile Bcc
 * stehen; die Empfänger bekamen sie nie zu sehen. Belegt liest sie bei jedem Zugriff aus dem Original und speichert sie
 * nirgends, darum gilt das auch für Mails, die schon im Archiv liegen.
 */

const valuesOf = (head: Head, name: string) =>
  head.fields.filter((f) => f.name === name && f.value.trim()).map((f) => f.value);

/** Leere Gruppen, mit denen Mailprogramme sagen, dass sie die Empfänger weglassen; sie nennen niemanden */
const NOBODY = ["", "undisclosedrecipients:;", "undisclosedrecipients:", "unlistedrecipients:;", "unlistedrecipients:"];
const namesSomeone = (value: string) => !NOBODY.includes(value.replace(/[\s"_-]/g, "").toLowerCase());

/** Ob der Kopf Blindkopien nennt, die own nicht selbst verschickt hat; der Absender muss dafür eindeutig sein */
function namesForeignBcc(head: Head, own: string[]): boolean {
  return [
    ["bcc", "from"],
    ["resent-bcc", "resent-from"],
  ].some(([bcc, from]) => {
    if (!valuesOf(head, bcc!).some(namesSomeone)) return false;
    const senders = valuesOf(head, from!).flatMap((v) => addressParser(v, { flatten: true }));
    return senders.length !== 1 || !own.includes((senders[0]!.address ?? "").trim().toLowerCase());
  });
}

/** Zeilen, die in einer Datei mit unklarem Kopf Blindkopien nennen oder eine kodierte Mail enthalten können */
const MAY_NAME_BCC = /^[ \t]*(?:(?:resent-)?bcc|content-(?:type|transfer-encoding))[ \t]*:/im;

/** So tief dürfen Mails ineinander stecken; darunter sucht Belegt nicht weiter und gibt sie nicht heraus */
const MAX_DEPTH = 10;

/**
 * Ob in der Datei Blindkopien stehen, die own (Mailadressen, klein geschrieben) nicht sehen darf: im Kopf oder in einer
 * Mail, die darin steckt. isMail: Die Datei gilt als Mail; lässt sie sich dann nicht sicher lesen, ist die Antwort ja.
 * Sonst muss sie erst wie eine aussehen, denn eine angehängte .eml steht als Textdatei im Archiv.
 */
export async function hidesBcc(raw: Uint8Array, own: string[], isMail: boolean, depth = 0): Promise<boolean> {
  const head = readHead(raw);
  if (namesForeignBcc(head, own)) return true;
  const hasHead = ["from", "to", "subject", "date", "received", "message-id"].filter((f) => valuesOf(head, f).length);
  // Eine gewöhnliche Datei: Ein Kopf hat einen Absender und mindestens ein weiteres der üblichen Felder
  if (!isMail && !(hasHead.length > 1 && hasHead[0] === "from")) return false;
  // „From: Berlin“, „To: Hamburg“ und dann Fließtext ist keine Mail
  if (!head.clear) return isMail || MAY_NAME_BCC.test(Buffer.from(raw).toString("latin1"));
  if (depth >= MAX_DEPTH) return true;
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer", forceRfc822Attachments: true }).catch(
    (err: unknown) => {
      if (outOfMemory(err)) throw err;
      return null;
    },
  );
  if (!mail) return true;
  for (const a of mail.attachments) {
    const content = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
    if (await hidesBcc(content, own, looksLikeMail(a.mimeType, a.filename), depth + 1)) return true;
  }
  return false;
}

/** Ob eine Datei nach Typ oder Endung eine Mail ist */
export const looksLikeMail = (mimeType: string, fileName: string | null) =>
  mimeType === "message/rfc822" || /\.eml$/i.test(fileName ?? "");
